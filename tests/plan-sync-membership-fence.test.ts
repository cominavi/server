// End-to-end checks of the Shared Plan membership fence against the real
// PlanSyncObject: the paths that the TLA+ model in
// verification/shared-plan-sync/MembershipFence.tla found. Each test drives the
// Durable Object with real Automerge sync messages, a node:sqlite Durable
// Object storage, and the D1 revoke/reinstate code in shared-plans.ts.
import * as Automerge from "@automerge/automerge";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import * as Sentry from "@sentry/cloudflare";
import { scrubPlanSyncEvent } from "../src/lib/server/plan-sync-diagnostics";

import {
  applyPlanOperation,
  type PlanDocument,
} from "../src/lib/server/plan-document";
import { setPlanMemberRevoked } from "../src/lib/server/shared-plans";
import { SQLiteD1Database } from "./sqlite-d1";

// PlanSyncObject extends the Workers runtime base class. Only its constructor
// contract (ctx, env) matters here.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers") {
      return {
        url: "data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env;}}",
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});
const { PlanSyncObject } = await import("../src/lib/server/plan-sync-object");

const planID = "11111111-1111-4111-8111-111111111111";
const ownerPublicID = "00000000000000000000000000000001";
const editorPublicID = "00000000000000000000000000000002";

test("an open socket cannot carry an edit made while removed across a reinstatement", async () => {
  const plan = await planFixture();
  const device = await plan.bootstrapDevice();
  const session = await plan.connect(device);
  assert.equal(await plan.syncUntilQuiet(device, session), null);

  // The revoke commits in D1; fencePlanMember has not reached the Durable
  // Object yet (it failed or is queued), so the socket stays open.
  await plan.revokeEditor({ fence: false });
  const operationID = device.edit(9001);
  await plan.reinstateEditor();

  const error = await plan.syncUntilQuiet(device, session);
  assert.equal(error?.code, "membership_revoked");
  assert.equal(plan.serverHasOperation(operationID), false);
});

test("a frame queued behind other Durable Object work across a revoke and reinstate is rejected", async () => {
  const plan = await planFixture();
  const device = await plan.bootstrapDevice();
  const session = await plan.connect(device);
  assert.equal(await plan.syncUntilQuiet(device, session), null);

  await plan.revokeEditor({ fence: false });
  const operationID = device.edit(9002);
  const release = plan.blockQueue();
  const delivered = plan.deliverNextFrame(device, session);
  await plan.reinstateEditor();
  release();
  await delivered;

  assert.equal(session.lastError()?.code, "membership_revoked");
  assert.equal(plan.serverHasOperation(operationID), false);
});

test("an offline replica that negotiated before removal cannot upload after reinstatement", async () => {
  const plan = await planFixture();
  const device = await plan.bootstrapDevice();
  const first = await plan.connect(device);
  assert.equal(await plan.syncUntilQuiet(device, first), null);
  await plan.disconnect(first);

  await plan.revokeEditor({ fence: true });
  const operationID = device.edit(9003);
  await plan.reinstateEditor();

  const second = await plan.connect(device);
  const error = await plan.syncUntilQuiet(device, second);
  assert.equal(error?.code, "unregistered_plan_actor");
  assert.equal(plan.serverHasOperation(operationID), false);
});

test("F1 offline: a replica that presents the generation of its bootstrap cannot upload edits made while removed", async () => {
  // The counterexample of cominavi/cominavi#69: the replica bootstraps in
  // generation 1 and gets authority from a hello whose frames never arrive,
  // so the server has no actor_registry row for it. The member is revoked
  // (2) and reinstated (3) while the device is offline and edits.
  const plan = await planFixture();
  const observer = await plan.connectObserver();
  const device = await plan.bootstrapDevice();
  assert.equal(device.generation, 1);
  const first = await plan.connect(device);
  await plan.disconnect(first);

  await plan.revokeEditor({ fence: true });
  const operationID = device.edit(9004);
  await plan.reinstateEditor();

  const second = await plan.connect(device);
  assert.equal(second.hello.membershipGeneration, 3);
  const error = await plan.syncUntilQuiet(device, second);
  assert.equal(error?.code, "unregistered_plan_actor");
  assert.equal(plan.serverHasOperation(operationID), false);
  assert.equal(plan.actorRegistryRows(), 0);
  assert.equal(observer.socket.sent.filter(isSync).length, 0);
  assert.equal(plan.notificationCount(), 0);
});

test("valid offline edits made while active sync on the next connect in the same generation", async () => {
  const plan = await planFixture();
  const observer = await plan.connectObserver();
  const device = await plan.bootstrapDevice();
  const first = await plan.connect(device);
  // iOS persists offlineMutationAuthority on the hello; the connection drops
  // before any frame of this session reaches the Durable Object, so the
  // server has no actor_registry row for the replica.
  await plan.disconnect(first);
  const operationID = device.edit(9008);

  const second = await plan.connect(device);
  assert.equal(await plan.syncUntilQuiet(device, second), null);
  assert.equal(plan.serverHasOperation(operationID), true);
  assert.equal(plan.actorRegistryRows(), 1);
  await plan.drain();
  assert.ok(observer.socket.sent.filter(isSync).length > 0);
  assert.ok(plan.notificationCount() > 0);
});

test("a client that presents no generation is bound until the rollout switch is on", async () => {
  for (const requireGeneration of [false, true]) {
    const plan = await planFixture({ requireGeneration });
    const device = await plan.bootstrapDevice();
    const first = await plan.connect(device, { present: null });
    await plan.disconnect(first);
    const operationID = device.edit(9009);

    const second = await plan.connect(device, { present: null });
    const error = await plan.syncUntilQuiet(device, second);
    if (requireGeneration) {
      assert.equal(error?.code, "unregistered_plan_actor");
      assert.equal(plan.serverHasOperation(operationID), false);
    } else {
      assert.equal(error, null);
      assert.equal(plan.serverHasOperation(operationID), true);
    }
  }
});

test("F1 offline stays open for a client that presents no generation until the rollout switch is on", async () => {
  // Legacy iOS builds cannot present the generation. While
  // COMINAVI_SYNC_REQUIRE_MEMBERSHIP_GENERATION is "false" the server keeps
  // their old behavior, so this route of finding F1 stays open for them.
  for (const requireGeneration of [false, true]) {
    const plan = await planFixture({ requireGeneration });
    const device = await plan.bootstrapDevice();
    const first = await plan.connect(device, { present: null });
    await plan.disconnect(first);

    await plan.revokeEditor({ fence: true });
    const operationID = device.edit(9010);
    await plan.reinstateEditor();

    const second = await plan.connect(device, { present: null });
    const error = await plan.syncUntilQuiet(device, second);
    assert.equal(
      plan.serverHasOperation(operationID),
      !requireGeneration,
      `requireGeneration=${requireGeneration}`,
    );
    if (requireGeneration) assert.equal(error?.code, "unregistered_plan_actor");
  }
});

test("a known replica that presents another generation than its binding is rejected", async () => {
  const plan = await planFixture();
  const device = await plan.bootstrapDevice();
  const first = await plan.connect(device);
  assert.equal(await plan.syncUntilQuiet(device, first), null);
  assert.equal(plan.actorRegistryRows(), 1);
  await plan.disconnect(first);
  const operationID = device.edit(9011);

  const second = await plan.connect(device, { present: 2 });
  const error = await plan.syncUntilQuiet(device, second);
  assert.equal(error?.code, "unregistered_plan_actor");
  assert.equal(plan.serverHasOperation(operationID), false);
});

test("the hello carries the session's membership generation and a malformed presented generation is refused", async () => {
  const plan = await planFixture();
  const device = await plan.bootstrapDevice();
  const first = await plan.connect(device);
  assert.equal(first.hello.membershipGeneration, 1);
  await plan.disconnect(first);
  await plan.revokeEditor({ fence: true });
  await plan.reinstateEditor();
  const rebuilt = await plan.bootstrapDevice();
  assert.equal(rebuilt.generation, 3);
  const second = await plan.connect(rebuilt);
  assert.equal(second.hello.membershipGeneration, 3);

  for (const value of ["0", "01", "-1", "1.0", "abc", "", "9007199254740992"]) {
    assert.equal(await plan.connectStatus(value), 400, value);
  }
});

test("edits in the replica's own generation and a fresh replica after reinstatement are admitted", async () => {
  const plan = await planFixture();
  const device = await plan.bootstrapDevice();
  const session = await plan.connect(device);
  assert.equal(await plan.syncUntilQuiet(device, session), null);
  const online = device.edit(9005);
  assert.equal(await plan.syncUntilQuiet(device, session), null);
  assert.equal(plan.serverHasOperation(online), true);

  // Offline edits in the same generation, after the replica is known.
  await plan.disconnect(session);
  const offline = device.edit(9006);
  const later = await plan.connect(device);
  assert.equal(await plan.syncUntilQuiet(device, later), null);
  assert.equal(plan.serverHasOperation(offline), true);
  await plan.disconnect(later);

  await plan.revokeEditor({ fence: true });
  await plan.reinstateEditor();
  const rebuilt = await plan.bootstrapDevice();
  const fresh = await plan.connect(rebuilt);
  assert.equal(await plan.syncUntilQuiet(rebuilt, fresh), null);
  const afterReinstatement = rebuilt.edit(9007);
  assert.equal(await plan.syncUntilQuiet(rebuilt, fresh), null);
  assert.equal(plan.serverHasOperation(afterReinstatement), true);
});

// --- harness ----------------------------------------------------------------

test("instrumented WebSocket correlates a rejected frame to a scrubbed SDK envelope", async () => {
  const events: Sentry.ErrorEvent[] = [];
  const plan = await planFixture({ events });
  const device = await plan.bootstrapDevice();
  const session = await plan.connect(device);
  assert.equal(await plan.syncUntilQuiet(device, session), null);
  assert.equal(events.length, 0);
  device.edit(9012);
  session.nextSeq++;
  const error = await plan.syncUntilQuiet(device, session);
  assert.equal(error?.code, "sync_sequence_violation");
  assert.match(error.diagnosticID!, /^[0-9a-f]{32}$/);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.event_id, error.diagnosticID);
  assert.equal(events[0]?.tags?.stage, "receipt");
  assert.equal(events[0]?.contexts?.plan_sync?.seq, session.nextSeq - 1);
  for (const value of [
    planID,
    editorPublicID,
    device.actorID,
    device.replicaID,
    session.sessionID,
  ]) {
    assert.ok(!JSON.stringify(events).includes(value));
  }
});

for (const fault of ["storage", "churn", "reply"] as const) {
  test(`a transient ${fault} failure renegotiates the same edit without quarantining the replica`, async () => {
    const events: Sentry.ErrorEvent[] = [];
    const plan = await planFixture({ events });
    const device = await plan.bootstrapDevice();
    const session = await plan.connect(device);
    assert.equal(await plan.syncUntilQuiet(device, session), null);
    const observer = await plan.connectObserver();
    const id = device.edit(9013);
    if (fault === "reply") session.socket.failNextAck = true;
    else plan.inject(fault);
    const error = await plan.syncUntilQuiet(device, session);
    assert.equal(
      error?.code,
      fault === "churn"
        ? "sync_authority_changed"
        : "sync_temporarily_unavailable",
    );
    assert.equal(error?.retryable, true);
    assert.equal(events[0]?.contexts?.plan_sync?.committed, fault === "reply");
    assert.equal(plan.serverHasOperation(id), fault === "reply");
    assert.equal(observer.socket.sent.some(isSync), fault === "reply");
    assert.equal(plan.notificationCount() > 0, fault === "reply");
    assert.ok(!JSON.stringify(events).includes("SECRET"));
    const resumed = await plan.connect(device);
    assert.equal(await plan.syncUntilQuiet(device, resumed), null);
    assert.equal(plan.serverHasOperation(id), true);
    assert.equal(plan.actorRegistryRows(), 1);
    assert.equal(plan.ledgerSize(), 1);
  });
}

test("a dead origin socket cannot abort fanout or throw from the rejection path", async () => {
  const plan = await planFixture();
  const device = await plan.bootstrapDevice();
  const session = await plan.connect(device);
  assert.equal(await plan.syncUntilQuiet(device, session), null);
  const observer = await plan.connectObserver();
  session.socket.send = () => {
    throw new Error("socket closed");
  };
  const id = device.edit(9014);
  await plan.deliverNextFrame(device, session);
  await plan.drain();
  assert.equal(plan.serverHasOperation(id), true);
  assert.ok(observer.socket.sent.some(isSync));
  assert.ok(plan.notificationCount() > 0);
});

interface ServerMessage {
  retryable?: boolean;
  type: string;
  code?: string;
  diagnosticID?: string;
  membershipGeneration?: number;
  sessionID?: string;
  seq?: number;
  frameID?: string;
  payload?: string;
}

class FakeSocket {
  readonly sent: ServerMessage[] = [];
  closed: { code: number; reason: string } | null = null;
  private attachment: unknown = null;
  read = 0;

  failNextAck = false;
  send(message: string): void {
    const parsed = JSON.parse(message) as ServerMessage;
    if (this.failNextAck && parsed.type === "ack") {
      this.failNextAck = false;
      throw new Error("SECRET");
    }
    this.sent.push(parsed);
  }

  close(code: number, reason: string): void {
    this.closed ??= { code, reason };
  }

  serializeAttachment(value: unknown): void {
    this.attachment = structuredClone(value);
  }

  deserializeAttachment(): unknown {
    return this.attachment;
  }
}

function isSync(message: ServerMessage): boolean {
  return message.type === "sync";
}

class Device {
  readonly replicaID = crypto.randomUUID();
  readonly actorID = randomHex(16);
  document: Automerge.Doc<PlanDocument>;

  // generation: the membership generation that the bootstrap snapshot sent,
  // stored with the replica and presented on every upgrade.
  constructor(
    bytes: Uint8Array,
    readonly generation: number,
  ) {
    this.document = Automerge.load<PlanDocument>(bytes, {
      actor: this.actorID,
    });
  }

  edit(wcID: number): string {
    const operationID = crypto.randomUUID();
    this.document = Automerge.change(
      this.document,
      { message: `operation:${operationID}` },
      (draft) =>
        applyPlanOperation(draft, operationID, {
          type: "shared_plan.circle.presence.v1",
          actorUserID: editorPublicID,
          payload: { v: 1, wcID, state: "active" },
        }),
    );
    return operationID;
  }
}

class Session {
  syncState = Automerge.initSyncState();
  nextSeq = 1;

  constructor(
    readonly sessionID: string,
    readonly socket: FakeSocket,
    readonly hello: ServerMessage,
  ) {}

  lastError(): ServerMessage | null {
    return (
      this.socket.sent.findLast((message) => message.type === "error") ?? null
    );
  }
}

async function planFixture(
  options: { requireGeneration?: boolean; events?: Sentry.ErrorEvent[] } = {},
) {
  const d1 = new SQLiteD1Database(d1Schema);
  d1.native.exec(`
    INSERT INTO users (id, public_id, display_name) VALUES
      (1, '${ownerPublicID}', 'Owner'), (2, '${editorPublicID}', 'Editor');
    INSERT INTO shared_plans (
      id, comiket_no, name, owner_user_id, revision, created_at, updated_at
    ) VALUES ('${planID}', 108, 'Fence', 1, 1, 1000, 1000);
    INSERT INTO shared_plan_members (
      plan_id, user_id, role, joined_at, revoked_at, updated_at
    ) VALUES ('${planID}', 1, 'owner', 1000, NULL, 1000),
             ('${planID}', 2, 'editor', 1000, NULL, 1000);
  `);
  const storage = new DatabaseSync(":memory:");
  const accepted: FakeSocket[] = [];
  let queued = 0;
  const background: Promise<unknown>[] = [];
  let lastPair: FakeSocket[] = [];
  let failTransaction = false;
  let revisions = 0;
  let alarm: number | null = null;
  const ctx = {
    storage: {
      sql: {
        exec(query: string, ...params: unknown[]) {
          const rows = storage
            .prepare(query)
            .all(
              ...(params.map((value) =>
                value instanceof ArrayBuffer ? new Uint8Array(value) : value,
              ) as never[]),
            );
          return {
            toArray: () => rows,
            one: () => {
              if (rows.length !== 1) throw new Error("Expected one row.");
              return rows[0];
            },
          };
        },
      },
      transactionSync<T>(operation: () => T): T {
        storage.exec("BEGIN");
        try {
          const result = operation();
          if (failTransaction) {
            failTransaction = false;
            throw new Error("SECRET");
          }
          storage.exec("COMMIT");
          return result;
        } catch (error) {
          storage.exec("ROLLBACK");
          throw error;
        }
      },
      getAlarm: async () => {
        if (revisions > 0) {
          d1.native.exec("UPDATE shared_plans SET revision = revision + 1");
          revisions--;
        }
        return alarm;
      },
      setAlarm: async (time: number) => {
        alarm = time;
      },
      deleteAll: async () => {},
    },
    getWebSockets: () => accepted.filter((socket) => socket.closed === null),
    acceptWebSocket: (socket: FakeSocket) => accepted.push(socket),
    waitUntil: (promise: Promise<unknown>) =>
      background.push(promise.catch(() => undefined)),
  };
  const env = {
    COMINAVI_DB: d1.binding,
    COMINAVI_SHARED_PLAN_MUTATIONS_ENABLED: "true",
    COMINAVI_SYNC_REQUIRE_MEMBERSHIP_GENERATION: String(
      options.requireGeneration ?? false,
    ),
    COMINAVI_PUSH_QUEUE: {
      send: async () => {
        queued += 1;
      },
      sendBatch: async (messages: readonly unknown[]) => {
        queued += messages.length;
      },
    },
  };
  const SyncObject = options.events
    ? Sentry.instrumentDurableObjectWithSentry<
        Cloudflare.Env,
        InstanceType<typeof PlanSyncObject>,
        typeof PlanSyncObject
      >(
        () => ({
          dsn: "https://public@example.invalid/1",
          sendDefaultPii: false,
          maxBreadcrumbs: 0,
          beforeSend: scrubPlanSyncEvent,
          transport: () => ({
            send: async ([, items]) => {
              for (const [header, payload] of items) {
                if (header.type === "event")
                  options.events!.push(payload as Sentry.ErrorEvent);
              }
              return { statusCode: 200 };
            },
            flush: async () => true,
          }),
        }),
        PlanSyncObject,
      )
    : PlanSyncObject;
  const object = new SyncObject(ctx as never, env as never) as unknown as {
    fetch(request: Request): Promise<Response>;
    webSocketMessage(socket: FakeSocket, message: string): Promise<void>;
    webSocketClose(socket: FakeSocket): Promise<void>;
    operations: { run<T>(operation: () => Promise<T>): Promise<T> };
  };
  let revision = 1;
  let requestNumber = 0;

  const drain = async () => {
    while (background.length > 0) await background.shift();
  };
  const headers = (
    extra: Record<string, string> = {},
    user: { id: string; publicID: string } = {
      id: "2",
      publicID: editorPublicID,
    },
  ) => ({
    "X-ComiNavi-User-ID": user.id,
    "X-ComiNavi-User-Public-ID": user.publicID,
    "X-ComiNavi-Auth-Version": "1",
    "X-ComiNavi-Plan-ID": planID,
    "X-ComiNavi-Comiket-No": "108",
    ...extra,
  });
  const membership = async (revoked: boolean) => {
    requestNumber += 1;
    await setPlanMemberRevoked(
      d1.binding,
      { subject: ownerPublicID, userID: 1, authVersion: 1 },
      planID,
      editorPublicID,
      { requestID: `fence-request-${requestNumber}`, baseRevision: revision },
      revoked,
      1_000_000 + requestNumber * 1_000,
    );
    revision += 1;
  };
  const applyServerMessages = (device: Device, session: Session) => {
    let error: ServerMessage | null = null;
    while (session.socket.read < session.socket.sent.length) {
      const message = session.socket.sent[session.socket.read]!;
      session.socket.read += 1;
      if (message.type === "error") error = message;
      if (message.type === "sync") {
        [device.document, session.syncState] = Automerge.receiveSyncMessage(
          device.document,
          session.syncState,
          Uint8Array.from(Buffer.from(message.payload!, "base64url")),
        );
      }
    }
    return error;
  };

  const openSession = async (
    requestHeaders: Record<string, string>,
  ): Promise<Session> => {
    const OriginalResponse = globalThis.Response;
    const pairs = globalThis as unknown as { WebSocketPair: unknown };
    pairs.WebSocketPair = function WebSocketPair() {
      lastPair = [new FakeSocket(), new FakeSocket()];
      return lastPair;
    };
    globalThis.Response = new Proxy(OriginalResponse, {
      construct(target, args: [BodyInit | null, ResponseInit?]) {
        if (args[1]?.status === 101) return { status: 101 };
        return Reflect.construct(target, args);
      },
    });
    try {
      const response = await object.fetch(
        new Request("https://plan-sync.internal/connect", {
          headers: requestHeaders,
        }),
      );
      assert.equal(response.status, 101);
    } finally {
      globalThis.Response = OriginalResponse;
    }
    await drain();
    const socket = lastPair[1]!;
    const hello = socket.sent[0];
    assert.equal(hello?.type, "hello");
    socket.read = 1;
    return new Session(hello.sessionID!, socket, hello);
  };

  return {
    async bootstrapDevice(): Promise<Device> {
      const response = await object.fetch(
        new Request("https://plan-sync.internal/snapshot", {
          headers: headers(),
        }),
      );
      const body = (await response.json()) as {
        document: string;
        membershipGeneration: number;
      };
      return new Device(
        Uint8Array.from(Buffer.from(body.document, "base64url")),
        body.membershipGeneration,
      );
    },

    // present: the generation to present; null presents none (a client from
    // before the presented generation). Defaults to the device's stored one.
    async connect(
      device: Device,
      options: { present?: number | null } = {},
    ): Promise<Session> {
      const present =
        options.present === undefined ? device.generation : options.present;
      return openSession(
        headers({
          Upgrade: "websocket",
          ...(present === null
            ? {}
            : { "X-ComiNavi-Membership-Generation": String(present) }),
        }),
      );
    },

    // The owner's open session: it receives the broadcast of any commit.
    async connectObserver(): Promise<Session> {
      return openSession(
        headers({ Upgrade: "websocket" }, { id: "1", publicID: ownerPublicID }),
      );
    },

    async connectStatus(presented: string): Promise<number> {
      const response = await object.fetch(
        new Request("https://plan-sync.internal/connect", {
          headers: headers({
            Upgrade: "websocket",
            "X-ComiNavi-Membership-Generation": presented,
          }),
        }),
      );
      return response.status;
    },

    drain,
    inject(fault: "storage" | "churn") {
      if (fault === "storage") failTransaction = true;
      else revisions = 3;
    },
    ledgerSize() {
      return storage
        .prepare(
          "SELECT SUM(entry_count) AS total FROM operation_ledger_batches_v2",
        )
        .get()?.total;
    },

    async disconnect(session: Session): Promise<void> {
      session.socket.close(1000, "client_closed");
      await object.webSocketClose(session.socket);
    },

    async deliverNextFrame(device: Device, session: Session): Promise<boolean> {
      const [state, message] = Automerge.generateSyncMessage(
        device.document,
        session.syncState,
      );
      session.syncState = state;
      if (!message) return false;
      await object.webSocketMessage(
        session.socket,
        JSON.stringify({
          v: 1,
          type: "sync",
          planID,
          sessionID: session.sessionID,
          replicaID: device.replicaID,
          actorID: device.actorID,
          seq: session.nextSeq++,
          frameID: crypto.randomUUID(),
          payload: Buffer.from(message).toString("base64url"),
        }),
      );
      return true;
    },

    async syncUntilQuiet(
      device: Device,
      session: Session,
    ): Promise<ServerMessage | null> {
      for (let round = 0; round < 10; round += 1) {
        if (session.socket.closed) return session.lastError();
        const sent = await this.deliverNextFrame(device, session);
        await drain();
        const error = applyServerMessages(device, session);
        if (error) return error;
        if (session.socket.closed) return session.lastError();
        if (!sent) return null;
      }
      throw new Error("Sync did not become quiet.");
    },

    blockQueue(): () => void {
      let release!: () => void;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      void object.operations.run(() => blocked);
      return release;
    },

    async revokeEditor(options: { fence: boolean }): Promise<void> {
      await membership(true);
      if (options.fence) {
        await object.fetch(
          new Request("https://plan-sync.internal/fence-member", {
            method: "POST",
            headers: { "X-ComiNavi-User-Public-ID": editorPublicID },
          }),
        );
      }
    },

    async reinstateEditor(): Promise<void> {
      await membership(false);
    },

    actorRegistryRows(): number {
      return (
        storage
          .prepare("SELECT COUNT(*) AS count FROM actor_registry")
          .get() as {
          count: number;
        }
      ).count;
    },

    // Notification events that the Durable Object prepared or sent.
    notificationCount(): number {
      const prepared = storage
        .prepare(
          "SELECT COALESCE(SUM(event_count), 0) AS count FROM local_notification_event_batches_v3",
        )
        .get() as { count: number };
      return prepared.count + queued;
    },

    serverHasOperation(operationID: string): boolean {
      const row = storage
        .prepare("SELECT bytes FROM plan_document WHERE singleton = 1")
        .get() as { bytes: Uint8Array };
      const document = Automerge.load<PlanDocument>(new Uint8Array(row.bytes));
      return operationID in document.operations;
    },
  };
}

function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

const d1Schema = `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    public_id TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    avatar_provider_url TEXT,
    avatar_object_key TEXT,
    avatar_content_type TEXT,
    profile_revision INTEGER NOT NULL DEFAULT 1,
    auth_version INTEGER NOT NULL DEFAULT 1,
    deletion_pending_at INTEGER
  );
  CREATE TABLE shared_plans (
    id TEXT PRIMARY KEY,
    comiket_no INTEGER NOT NULL,
    name TEXT NOT NULL,
    owner_user_id INTEGER NOT NULL REFERENCES users(id),
    archived_at INTEGER,
    revision INTEGER NOT NULL,
    notification_epoch INTEGER NOT NULL DEFAULT 1,
    last_mutation_scope TEXT,
    last_mutation_request_id TEXT,
    last_mutation_payload_hash TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE shared_plan_members (
    plan_id TEXT NOT NULL REFERENCES shared_plans(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    role TEXT NOT NULL,
    joined_at INTEGER NOT NULL,
    revoked_at INTEGER,
    notification_epoch INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (plan_id, user_id)
  );
  CREATE TABLE shared_plan_requests (
    user_id INTEGER NOT NULL REFERENCES users(id),
    scope TEXT NOT NULL,
    request_id TEXT NOT NULL,
    operation TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    resource_id TEXT NOT NULL,
    result_revision INTEGER,
    result_status TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, scope, request_id)
  );
  CREATE TABLE shared_plan_invitations (
    id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL REFERENCES shared_plans(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    created_by_user_id INTEGER NOT NULL REFERENCES users(id),
    expires_at INTEGER NOT NULL,
    revoked_at INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE shared_plan_events (
    id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL REFERENCES shared_plans(id) ON DELETE CASCADE
  );
  CREATE TABLE shared_plan_notification_deliveries (
    id INTEGER PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES shared_plan_events(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    status TEXT NOT NULL,
    lease_expires_at INTEGER,
    last_error TEXT,
    updated_at INTEGER NOT NULL
  );
`;
