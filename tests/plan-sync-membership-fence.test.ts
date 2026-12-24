// End-to-end checks of the Shared Plan membership fence against the real
// PlanSyncObject: the paths that the TLA+ model in
// verification/shared-plan-sync/MembershipFence.tla found. Each test drives the
// Durable Object with real Automerge sync messages, a node:sqlite Durable
// Object storage, and the D1 revoke/reinstate code in shared-plans.ts.
import * as Automerge from "@automerge/automerge";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import * as Sentry from "@sentry/cloudflare";
import { scrubPlanSyncEvent } from "../src/lib/server/plan-sync-diagnostics";

import {
  applyPlanOperation,
  type PlanDocument,
  type PlanOperation,
} from "../src/lib/server/plan-document";
import { setPlanMemberRevoked } from "../src/lib/server/shared-plans";
import { SQLiteD1Database } from "./sqlite-d1";
import { turnTakingFixture } from "./turn-taking-history";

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

// Automerge `fork_at` is `fork` with heads. It must not run in the Durable
// Object (see replayHistory in plan-document.ts), so here it always fails,
// and not only on the histories that make it panic.
const automergeHandle = Object.getPrototypeOf(
  Automerge.getBackend(Automerge.init()),
) as Record<string, (...parameters: unknown[]) => unknown>;
const plainFork = automergeHandle.fork!;
const forkBalance = { now: 0, peak: 0 };
automergeHandle.fork = function (actor, heads) {
  assert.equal(heads, undefined, "Automerge fork_at was called.");
  forkBalance.now += 1;
  forkBalance.peak = Math.max(forkBalance.peak, forkBalance.now);
  return plainFork.call(this, actor);
};
const plainFree = automergeHandle.free!;
automergeHandle.free = function () {
  forkBalance.now -= 1;
  return plainFree.call(this);
};

// What a trap leaves behind: wasm-bindgen refuses every later call on the
// handle with this plain error, and `Automerge.change` makes one to roll back.
const borrowedHandle = Object.fromEntries(
  Object.getOwnPropertyNames(automergeHandle).map((name) => [
    name,
    () => {
      throw new Error(
        "recursive use of an object detected which would lead to unsafe aliasing in rust",
      );
    },
  ]),
);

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

// The rest are not fence checks, but they need the same harness. Automerge 3.2.6 `fork_at` panicked on the history that
// two devices make when they edit in turn, and the object called it for every
// frame. About every second such plan rejected every later frame as
// `invalid_sync_frame`, which a 1.0 client treats as final.
test("two devices that edit in turn keep committing", async () => {
  const plan = await planFixture();
  const devices = [await plan.bootstrapDevice(), await plan.bootstrapDevice()];
  const sessions = [
    await plan.connect(devices[0]!),
    await plan.connect(devices[1]!),
  ];
  let redundantDependencies = 0;
  for (let turn = 0; turn < 14; turn += 1) {
    const device = devices[turn % 2]!;
    const session = sessions[turn % 2]!;
    // The server announces the other device's commit; the device asks for
    // the change in its next exchange and then has it.
    for (let exchange = 0; exchange < 2; exchange += 1)
      assert.equal(await plan.syncUntilQuiet(device, session), null);
    const operationID = device.edit(9100 + turn);
    const change = Automerge.decodeChange(
      Automerge.getLastLocalChange(device.document)!,
    );
    if (change.deps.length === 2) redundantDependencies += 1;
    assert.equal(
      await plan.syncUntilQuiet(device, session),
      null,
      `turn ${turn}`,
    );
    assert.equal(plan.serverHasOperation(operationID), true, `turn ${turn}`);
    assert.equal(session.socket.closed, null);
  }
  // From the third edit on, a change depends on the other device's last
  // change and on the device's own previous change, an ancestor of it. The
  // order of the two decided whether `fork_at` panicked, so twelve of them
  // make this test fail on the old code in all but one run in 4,096.
  assert.equal(redundantDependencies, 12);
});

// Stored documents are never rewritten, so a plan that two devices already
// edited in turn must work as it is.
test("a plan with any stored iOS history opens and accepts frames", async () => {
  const stored: Array<[string, Uint8Array]> = [
    ["turn-taking", readFileSync(turnTakingFixture)],
    ["ios-undo", readFileSync("tests/fixtures/ios-undo.am")],
    ...[
      "automerge-swift-authored-v1",
      "automerge-swift-named-need-v1",
      "automerge-swift-scalar-conflicts-v1",
    ].flatMap((name) =>
      documentsIn(
        JSON.parse(readFileSync(`tests/fixtures/${name}.json`, "utf8")),
        name,
      ),
    ),
  ];
  assert.equal(stored.length, 67);
  for (const [name, bytes] of stored) {
    const history = Automerge.getChangesMetaSince(
      Automerge.load<PlanDocument>(new Uint8Array(bytes)),
      [],
    );
    const plan = await planFixture({ stored: bytes });
    // A new device, then each device of the history as it returns: a change of
    // that one also depends on its own previous change.
    const actors = new Set(history.slice(1).map((change) => change.actor));
    for (const [index, actor] of [undefined, ...actors].entries()) {
      const device = await plan.bootstrapDevice(actor);
      const session = await plan.connect(device);
      assert.equal(await plan.syncUntilQuiet(device, session), null, name);
      if (index === 0)
        assert.deepEqual(plan.storedBytes(), new Uint8Array(bytes), name);
      const operationID = device.edit(9500 + index);
      assert.equal(await plan.syncUntilQuiet(device, session), null, name);
      assert.equal(plan.serverHasOperation(operationID), true, name);
    }
    const kept = new Set(
      Automerge.getChangesMetaSince(
        Automerge.load<PlanDocument>(plan.storedBytes()),
        [],
      ).map((change) => change.hash),
    );
    assert.ok(
      history.every((change) => kept.has(change.hash)),
      name,
    );
  }
});

// Automerge reads conflicts from the newest state of a handle. While the
// object received a frame on the handle of the stored document, a resolution
// removed its own conflict from the document it was checked against, and
// every one was rejected as `invalid_plan_operation`.
test("a resolution of a parent conflict is accepted", async () => {
  const fixtures = ["automerge-swift-authored-v1", "automerge-sync-v1"].map(
    (name) => JSON.parse(readFileSync(`tests/fixtures/${name}.json`, "utf8")),
  );
  const vectors: Array<{ beforeDocument: string; afterDocument: string }> = [
    ...fixtures[0].resolverVectors,
    ...fixtures[1].parentResolutionVectors,
    ...fixtures[1].nestedParentResolutionVectors,
  ];
  assert.equal(vectors.length, 10);
  for (const vector of vectors) {
    const before = Buffer.from(vector.beforeDocument, "base64url");
    const known = Automerge.load<PlanDocument>(new Uint8Array(before));
    const resolution = Object.entries(
      Automerge.load<PlanDocument>(
        new Uint8Array(Buffer.from(vector.afterDocument, "base64url")),
      ).operations,
    ).find(([operationID]) => !(operationID in known.operations))![1];
    assert.match(resolution.type, /resolve_parent/);
    const plan = await planFixture({ stored: before });
    const device = await plan.bootstrapDevice();
    const session = await plan.connect(device);
    assert.equal(await plan.syncUntilQuiet(device, session), null);
    const operationID = device.apply({
      type: resolution.type,
      payload: JSON.parse(JSON.stringify(resolution.payload)),
    });
    assert.equal(await plan.syncUntilQuiet(device, session), null);
    assert.equal(plan.serverHasOperation(operationID), true);
  }
});

// 1.0 and 1.0.1 combine the copies of a circle that two members added without
// asking a person, for every such circle at once, and a rejection blocks the
// plan on that device.
const combine = (wcID: number, selectedParentOperationID: string) => ({
  type: "shared_plan.circle.resolve_parent.v1" as const,
  payload: {
    v: 1,
    wcID,
    selectedParentOperationID,
    state: "active",
    nestedResolutions: [],
  },
});

test("parent resolutions are accepted after other edits and in one frame", async () => {
  const { plan, devices, sessions, syncBoth } = await twoDevices();
  const [first, second] = devices;
  const roots = [9701, 9702].map((wcID) => first.edit(wcID));
  for (const wcID of [9701, 9702]) second.edit(wcID);
  await syncBoth();
  // Another edit is already stored when the frame arrives, and the frame has
  // an ordinary edit and two resolutions.
  second.edit(9703);
  assert.equal(await plan.syncUntilQuiet(second, sessions[1]), null);
  const operationIDs = [
    first.edit(9704),
    first.apply(combine(9701, roots[0]!)),
    first.apply(combine(9702, roots[1]!)),
  ];
  await syncBoth();
  // The same on top of the stored heads.
  const needID = crypto.randomUUID();
  const needs = devices.map((device) =>
    device.apply({
      type: "shared_plan.need.create.v1",
      payload: {
        v: 1,
        wcID: 9701,
        needID,
        requesterUserID: editorPublicID,
        wantedQuantity: 1,
      },
    }),
  );
  await syncBoth();
  operationIDs.push(
    first.edit(9705),
    first.apply({
      type: "shared_plan.need.resolve_parent.v1",
      payload: {
        v: 1,
        wcID: 9701,
        needID,
        selectedParentOperationID: needs[0]!,
        state: "active",
        nestedResolutions: [],
      },
    }),
  );
  await syncBoth();
  for (const operationID of operationIDs)
    assert.equal(plan.serverHasOperation(operationID), true);
  const { circles } = second.document;
  for (const wcID of ["9701", "9702"])
    assert.equal(Automerge.getConflicts(circles, wcID), undefined);
  assert.equal(
    Automerge.getConflicts(circles["9701"]!.needs, needID),
    undefined,
  );
});

/** The reads of a whole history or document while `run` runs. */
async function countWholeReads(run: () => Promise<void>) {
  const reads = { getChanges: 0, getChangesMeta: 0, materialize: 0 };
  const names = Object.keys(reads) as Array<keyof typeof reads>;
  const plain = names.map((name) => automergeHandle[name]!);
  for (const [index, name] of names.entries())
    automergeHandle[name] = function (...parameters) {
      const [object] = parameters;
      if (name !== "materialize" || object === "/" || object === "_root")
        reads[name] += 1;
      return plain[index]!.apply(this, parameters);
    };
  try {
    await run();
  } finally {
    for (const [index, name] of names.entries())
      automergeHandle[name] = plain[index]!;
  }
  return reads;
}

for (const kind of ["parent resolutions", "circles after a removal"] as const)
  for (const storedFirst of [false, true])
    test(`a validation reads the whole history a fixed number of times: ${kind}${storedFirst ? ", behind another edit" : ""}`, async () => {
      const readsFor = async (count: number) => {
        const { plan, devices, sessions, syncBoth } = await twoDevices();
        const [first, second] = devices;
        const circles = Array.from(
          { length: count },
          (_, index) => 9710 + index,
        );
        // The plan has a removed circle and an edit that is not a removal.
        first.edit(9708);
        first.apply({
          type: "shared_plan.circle.memo.splice.v1",
          payload: { v: 1, wcID: 9708, index: 0, deleteCount: 0, text: "a" },
        });
        const presence = (wcID: number, state: string) =>
          first.apply({
            type: "shared_plan.circle.presence.v1",
            payload: { v: 1, wcID, state },
          });
        presence(9708, "removed");
        const roots = circles.map((wcID) => first.edit(wcID));
        if (kind === "parent resolutions")
          for (const wcID of circles) second.edit(wcID);
        else for (const wcID of circles) presence(wcID, "removed");
        await syncBoth();
        if (storedFirst) {
          second.edit(9709);
          assert.equal(await plan.syncUntilQuiet(second, sessions[1]), null);
        }
        const operationIDs = circles.flatMap((wcID, index) =>
          kind === "parent resolutions"
            ? [first.apply(combine(wcID, roots[index]!))]
            : // A new circle, and one that comes back.
              [first.edit(9730 + index), first.edit(wcID)],
        );
        const reads = await countWholeReads(async () => {
          assert.equal(await plan.deliverNextFrame(first, sessions[0]), true);
        });
        assert.equal(sessions[0].lastError(), null);
        for (const operationID of operationIDs)
          assert.equal(plan.serverHasOperation(operationID), true);
        return reads;
      };
      assert.deepEqual(await readsFor(6), await readsFor(1));
    });

// The clients cannot show a plan in which two copies of one circle have the
// same root, so one blocked device is the smaller damage.
// cominavi/server#72. A resolution writes a new circle or need, so an edit
// that its device had not received goes to an object that nothing shows.
const lateWcID = 9780;
const lateEdits: Record<
  string,
  {
    edit(needID: string): Pick<PlanOperation, "type" | "payload">;
    shown(document: PlanDocument, needID: string): unknown;
    expected: unknown;
  }
> = {
  "a purchase mark": {
    edit: (needID) => ({
      type: "shared_plan.need.fulfilled_quantity.v1",
      payload: { v: 1, wcID: lateWcID, needID, fulfilledQuantity: 2 },
    }),
    shown: (document, needID) =>
      document.circles[lateWcID]!.needs[needID]!.fulfilledQuantity,
    expected: 2,
  },
  "a wanted quantity": {
    edit: (needID) => ({
      type: "shared_plan.need.wanted_quantity.v1",
      payload: { v: 1, wcID: lateWcID, needID, wantedQuantity: 5 },
    }),
    shown: (document, needID) =>
      document.circles[lateWcID]!.needs[needID]!.wantedQuantity,
    expected: 5,
  },
  "a buyer": {
    edit: (needID) => ({
      type: "shared_plan.need.buyer_allocation.v1",
      payload: {
        v: 1,
        wcID: lateWcID,
        needID,
        buyerUserID: ownerPublicID,
        quantity: 1,
      },
    }),
    shown: (document, needID) =>
      document.circles[lateWcID]!.needs[needID]!.buyerAllocations[
        ownerPublicID
      ],
    expected: 1,
  },
  "a deleted purchase": {
    edit: (needID) => ({
      type: "shared_plan.need.delete.v1",
      payload: { v: 1, wcID: lateWcID, needID },
    }),
    shown: (document, needID) =>
      document.circles[lateWcID]!.needs[needID]!.presence.state,
    expected: "removed",
  },
  "a new purchase": {
    edit: () => ({
      type: "shared_plan.need.create.v1",
      payload: {
        v: 1,
        wcID: lateWcID,
        needID: "22222222-2222-4222-8222-222222222222",
        requesterUserID: editorPublicID,
        wantedQuantity: 3,
        itemName: "Late",
        unitPrice: 500,
      },
    }),
    shown: (document) =>
      document.circles[lateWcID]!.needs["22222222-2222-4222-8222-222222222222"]
        ?.wantedQuantity,
    expected: 3,
  },
  "a memo": {
    edit: () => ({
      type: "shared_plan.circle.memo.splice.v1",
      payload: {
        v: 1,
        wcID: lateWcID,
        index: 0,
        deleteCount: 0,
        text: "Late",
      },
    }),
    shown: (document) => document.circles[lateWcID]!.memo,
    expected: "Late",
  },
  "a sold-out mark": {
    edit: () => ({
      type: "shared_plan.circle.communication.set.v1",
      payload: { v: 1, wcID: lateWcID, key: "so1.a", value: true },
    }),
    shown: (document) =>
      document.circles[lateWcID]!.communicationState["so1.a"],
    expected: true,
  },
};

/**
 * Two members added one circle. The first keeps its own copy; the second put a
 * purchase in the other copy. Nobody has combined them yet.
 */
async function circleAddedTwice() {
  const fixture = await twoDevices({ carryEdits: "true" });
  const [first, second] = fixture.devices;
  const root = first.edit(lateWcID);
  second.edit(lateWcID);
  const needID = crypto.randomUUID();
  second.apply({
    type: "shared_plan.need.create.v1",
    payload: {
      v: 1,
      wcID: lateWcID,
      needID,
      requesterUserID: editorPublicID,
      wantedQuantity: 2,
    },
  });
  return { ...fixture, first, second, root, needID };
}

for (const [name, late] of Object.entries(lateEdits))
  for (const editFirst of [false, true])
    test(`a late edit of a replaced copy stays visible: ${name}, ${editFirst ? "edit" : "resolution"} stored first`, async () => {
      const { plan, sessions, syncBoth, first, second, root, needID } =
        await circleAddedTwice();
      // The first device receives the copy of the second. The second has not
      // received the copy of the first when it edits.
      assert.equal(await plan.syncUntilQuiet(second, sessions[1]), null);
      const known = second.document;
      assert.equal(await plan.syncUntilQuiet(first, sessions[0]), null);
      assert.equal(second.document, known);
      const resolution = first.apply(combine(lateWcID, root));
      const edit = second.apply(late.edit(needID));
      const order = editFirst ? [1, 0] : [0, 1];
      for (const index of order)
        assert.equal(
          await plan.syncUntilQuiet(
            [first, second][index]!,
            sessions[index as 0 | 1],
          ),
          null,
        );
      await syncBoth();
      for (const operationID of [resolution, edit])
        assert.equal(plan.serverHasOperation(operationID), true);
      for (const device of [first, second]) {
        assert.equal(
          Automerge.getConflicts(device.document.circles, String(lateWcID)),
          undefined,
        );
        assert.equal(late.shown(device.document, needID), late.expected);
      }
      // The plan stays editable for both.
      first.edit(9790);
      second.edit(9791);
      await syncBoth();
    });

const bought = (needID: string, fulfilledQuantity: number) => ({
  type: "shared_plan.need.fulfilled_quantity.v1" as const,
  payload: { v: 1, wcID: lateWcID, needID, fulfilledQuantity },
});
const repeats = (document: PlanDocument, type: string) =>
  Object.values(document.operations).filter(
    (operation) => operation.type === type,
  ).length;

test("a late purchase and one after the resolution are a question", async () => {
  const { plan, sessions, syncBoth, first, second, root, needID } =
    await circleAddedTwice();
  assert.equal(await plan.syncUntilQuiet(second, sessions[1]), null);
  assert.equal(await plan.syncUntilQuiet(first, sessions[0]), null);
  first.apply(combine(lateWcID, root));
  first.apply(bought(needID, 1));
  second.apply(bought(needID, 2));
  await syncBoth();
  for (const { document } of [first, second]) {
    const need = document.circles[lateWcID]!.needs[needID]!;
    const values = Automerge.getConflicts(need, "fulfilledQuantity");
    assert.deepEqual(Object.values(values ?? {}).sort(), [1, 2]);
  }
});

test("a late purchase adds to one that the resolution knew", async () => {
  const { plan, sessions, syncBoth, first, second, root, needID } =
    await circleAddedTwice();
  assert.equal(await plan.syncUntilQuiet(second, sessions[1]), null);
  const third = await plan.bootstrapDevice();
  const thirdSession = await plan.connect(third);
  third.apply(bought(needID, 1));
  assert.equal(await plan.syncUntilQuiet(third, thirdSession), null);
  assert.equal(await plan.syncUntilQuiet(first, sessions[0]), null);
  first.apply(combine(lateWcID, root));
  // Without the purchase of the third device.
  second.apply(bought(needID, 2));
  await syncBoth();
  for (const { document } of [first, second])
    assert.equal(
      document.circles[lateWcID]!.needs[needID]!.fulfilledQuantity,
      3,
    );
});

test("a late edit survives a second resolution, and an edit of a kept copy is not repeated", async () => {
  const { plan, sessions, syncBoth, first, second, root, needID } =
    await circleAddedTwice();
  const third = await plan.bootstrapDevice();
  const thirdSession = await plan.connect(third);
  third.edit(lateWcID);
  third.apply({
    type: "shared_plan.circle.communication.set.v1",
    payload: { v: 1, wcID: lateWcID, key: "so1.b", value: true },
  });
  assert.equal(await plan.syncUntilQuiet(second, sessions[1]), null);
  assert.equal(await plan.syncUntilQuiet(first, sessions[0]), null);
  first.apply(combine(lateWcID, root));
  for (let round = 0; round < 3; round += 1) {
    assert.equal(await plan.syncUntilQuiet(first, sessions[0]), null);
    assert.equal(await plan.syncUntilQuiet(third, thirdSession), null);
  }
  assert.equal(
    repeats(third.document, "shared_plan.circle.communication.set.v1"),
    1,
  );
  // The first device combines again before it receives the late edit.
  first.apply(combine(lateWcID, root));
  second.apply(bought(needID, 2));
  assert.equal(await plan.syncUntilQuiet(second, sessions[1]), null);
  await syncBoth();
  for (const { document } of [first, second]) {
    const circle = document.circles[lateWcID]!;
    assert.equal(circle.needs[needID]!.fulfilledQuantity, 2);
    assert.equal(circle.communicationState["so1.b"], true);
    assert.equal(
      Automerge.getConflicts(document.circles, String(lateWcID)),
      undefined,
    );
    assert.equal(
      repeats(document, "shared_plan.need.fulfilled_quantity.v1"),
      3,
    );
  }
});

test("an offline batch on a replaced copy is repeated in order, once", async () => {
  const { plan, sessions, syncBoth, first, second, root, needID } =
    await circleAddedTwice();
  assert.equal(await plan.syncUntilQuiet(second, sessions[1]), null);
  assert.equal(await plan.syncUntilQuiet(first, sessions[0]), null);
  first.apply(combine(lateWcID, root));
  assert.equal(await plan.syncUntilQuiet(first, sessions[0]), null);
  const memo = (index: number, deleteCount: number, text: string) =>
    second.apply({
      type: "shared_plan.circle.memo.splice.v1",
      payload: { v: 1, wcID: lateWcID, index, deleteCount, text },
    });
  const newNeedID = crypto.randomUUID();
  second.apply(bought(needID, 1));
  memo(0, 0, "abc");
  second.apply({
    type: "shared_plan.need.create.v1",
    payload: {
      v: 1,
      wcID: lateWcID,
      needID: newNeedID,
      requesterUserID: editorPublicID,
      wantedQuantity: 3,
    },
  });
  memo(1, 1, "X");
  second.apply(bought(newNeedID, 3));
  second.apply(bought(needID, 2));
  await syncBoth();
  // A later edit does not repeat them again.
  first.edit(9790);
  second.apply(bought(needID, 1));
  await syncBoth();
  for (const { document } of [first, second]) {
    const circle = document.circles[lateWcID]!;
    assert.equal(circle.memo, "aXc");
    assert.equal(circle.needs[needID]!.fulfilledQuantity, 1);
    assert.equal(circle.needs[newNeedID]!.fulfilledQuantity, 3);
    assert.equal(
      Automerge.getConflicts(circle.needs[needID]!, "fulfilledQuantity"),
      undefined,
    );
    assert.equal(
      repeats(document, "shared_plan.need.fulfilled_quantity.v1"),
      3 * 2 + 1,
    );
  }
});

for (const limit of ["memo", "marks"] as const)
  test(`a frame whose repeat breaks a limit is stored without the repeat: ${limit}`, async () => {
    const { plan, sessions, syncBoth, first, second, root } =
      await circleAddedTwice();
    assert.equal(await plan.syncUntilQuiet(second, sessions[1]), null);
    assert.equal(await plan.syncUntilQuiet(first, sessions[0]), null);
    first.apply(combine(lateWcID, root));
    const edit = (device: typeof first, count: number, name: string) => {
      if (limit === "memo")
        device.apply({
          type: "shared_plan.circle.memo.splice.v1",
          payload: {
            v: 1,
            wcID: lateWcID,
            index: 0,
            deleteCount: 0,
            text: name.repeat(40_000),
          },
        });
      else
        for (let index = 0; index < count; index += 1)
          device.apply({
            type: "shared_plan.circle.communication.set.v1",
            payload: {
              v: 1,
              wcID: lateWcID,
              key: `so1.${name}${index}`,
              value: true,
            },
          });
    };
    edit(first, 60, "a");
    edit(second, 10, "b");
    const own = Object.keys(second.document.operations);
    await syncBoth();
    for (const operationID of own)
      assert.equal(plan.serverHasOperation(operationID), true);
    // The circle and the resolution of the first device, and its edits.
    const { circles, operations } = first.document;
    assert.equal(
      Object.keys(operations).length,
      own.length + 2 + (limit === "memo" ? 1 : 60),
    );
    const circle = circles[lateWcID]!;
    assert.equal(circle.memo.length, limit === "memo" ? 40_000 : 0);
    first.edit(9790);
    second.edit(9791);
    await syncBoth();
  });

test("a late edit of a replaced need stays visible", async () => {
  const { plan, devices, sessions, syncBoth } = await twoDevices({
    carryEdits: "true",
  });
  const [first, second] = devices;
  first.edit(lateWcID);
  await syncBoth();
  const needID = crypto.randomUUID();
  const roots = devices.map((device) =>
    device.apply({
      type: "shared_plan.need.create.v1",
      payload: {
        v: 1,
        wcID: lateWcID,
        needID,
        requesterUserID: editorPublicID,
        wantedQuantity: 1,
      },
    }),
  );
  assert.equal(await plan.syncUntilQuiet(second, sessions[1]), null);
  assert.equal(await plan.syncUntilQuiet(first, sessions[0]), null);
  first.apply({
    type: "shared_plan.need.resolve_parent.v1",
    payload: {
      v: 1,
      wcID: lateWcID,
      needID,
      selectedParentOperationID: roots[0]!,
      state: "active",
      nestedResolutions: [],
    },
  });
  second.apply(bought(needID, 1));
  await syncBoth();
  for (const { document } of [first, second])
    assert.equal(
      document.circles[lateWcID]!.needs[needID]!.fulfilledQuantity,
      1,
    );
});

test("a second resolution that keeps the same root is refused", async () => {
  const { plan, devices, sessions, syncBoth } = await twoDevices();
  const root = devices[0].edit(9706);
  devices[1].edit(9706);
  await syncBoth();
  const [kept, refused] = devices.map((device) =>
    device.apply(combine(9706, root)),
  );
  assert.equal(await plan.syncUntilQuiet(devices[0], sessions[0]), null);
  const error = await plan.syncUntilQuiet(devices[1], sessions[1]);
  assert.equal(error?.code, "invalid_plan_operation");
  assert.equal(plan.serverHasOperation(kept!), true);
  assert.equal(plan.serverHasOperation(refused!), false);
});

// An isolate has 128 MB, and a WebAssembly handle keeps its memory until the
// garbage collector runs. The validator needed one copy of the whole history
// for every change of an offline batch once any other edit was stored.
test("an offline batch behind another edit needs one history replay and few handles", async () => {
  const { plan, devices, sessions } = await twoDevices();
  devices[1].edit(9800);
  assert.equal(await plan.syncUntilQuiet(devices[1], sessions[1]), null);
  const operationIDs = Array.from({ length: 40 }, (_, index) =>
    devices[0].edit(9801 + index),
  );
  let replays = 0;
  const getChangesMeta = automergeHandle.getChangesMeta!;
  automergeHandle.getChangesMeta = function (...parameters) {
    replays += 0.5; // Once to select the changes, once to check them.
    return getChangesMeta.apply(this, parameters);
  };
  const before = forkBalance.now;
  forkBalance.peak = before;
  try {
    assert.equal(await plan.deliverNextFrame(devices[0], sessions[0]), true);
  } finally {
    automergeHandle.getChangesMeta = getChangesMeta;
  }
  assert.equal(sessions[0].lastError(), null);
  for (const operationID of operationIDs)
    assert.equal(plan.serverHasOperation(operationID), true);
  assert.equal(replays, 1);
  assert.ok(forkBalance.peak - before <= 4, `${forkBalance.peak - before}`);
});

test("an offline batch that received one of two other edits in the middle is accepted", async () => {
  const { plan, devices, sessions } = await twoDevices();
  const operationIDs = [devices[0].edit(9860)];
  // The first edit reaches the device between its own two, the second not yet.
  devices[1].edit(9861);
  devices[0].document = Automerge.merge(
    devices[0].document,
    devices[1].document,
  );
  devices[1].edit(9862);
  assert.equal(await plan.syncUntilQuiet(devices[1], sessions[1]), null);
  operationIDs.push(devices[0].edit(9863), devices[0].edit(9864));
  assert.equal(await plan.syncUntilQuiet(devices[0], sessions[0]), null);
  for (const operationID of operationIDs)
    assert.equal(plan.serverHasOperation(operationID), true);
});

test("a history replay that is not exact persists nothing and lets the client retry", async () => {
  const { plan, devices, sessions } = await twoDevices();
  devices[1].edit(9850);
  assert.equal(await plan.syncUntilQuiet(devices[1], sessions[1]), null);
  const operationID = devices[0].edit(9851);
  const before = plan.dumpStorage();
  const getChangesMeta = automergeHandle.getChangesMeta!;
  automergeHandle.getChangesMeta = function (...parameters) {
    automergeHandle.getChangesMeta = getChangesMeta;
    return (getChangesMeta.apply(this, parameters) as unknown[]).reverse();
  };
  const error = await plan.syncUntilQuiet(devices[0], sessions[0]);
  assert.equal(automergeHandle.getChangesMeta, getChangesMeta);
  assert.equal(error?.code, "sync_temporarily_unavailable");
  assert.equal(error?.retryable, true);
  assert.deepEqual(plan.dumpStorage(), before);
  const resumed = await plan.connect(devices[0]);
  assert.equal(await plan.syncUntilQuiet(devices[0], resumed), null);
  assert.equal(plan.serverHasOperation(operationID), true);
});

// A client treats an error with `retryable: false` and a code that it does not
// know as final and blocks the plan. A trap says nothing about its edit.
for (const method of [
  "receiveSyncMessage",
  "getChanges",
  "fork",
  "applyChanges",
  // The next two are inside Automerge.change.
  "putObject",
  "commit",
  "save",
  "generateSyncMessage",
]) {
  test(`a WebAssembly trap in ${method} persists nothing and lets the client retry`, async () => {
    const plan = await planFixture();
    const device = await plan.bootstrapDevice();
    const session = await plan.connect(device);
    assert.equal(await plan.syncUntilQuiet(device, session), null);
    const observer = await plan.connectObserver();
    const operationID = device.edit(9600);
    const before = plan.dumpStorage();
    plan.trapNextFrame(method);
    const error = await plan.syncUntilQuiet(device, session);
    assert.equal(error?.code, "sync_temporarily_unavailable");
    assert.equal(error?.retryable, true);
    assert.equal(session.socket.closed?.code, 4503);
    assert.deepEqual(plan.dumpStorage(), before);
    assert.equal(observer.socket.sent.some(isSync), false);

    const resumed = await plan.connect(device);
    assert.equal(await plan.syncUntilQuiet(device, resumed), null);
    assert.equal(plan.serverHasOperation(operationID), true);
    assert.equal(plan.ledgerSize(), 1);
  });
}

test("the reply to a change without its dependency asks for the dependency", async () => {
  const plan = await planFixture();
  const device = await plan.bootstrapDevice();
  const session = await plan.connect(device);
  assert.equal(await plan.syncUntilQuiet(device, session), null);
  const operationIDs = [device.edit(9601)];
  const missing = Automerge.getLastLocalChange(device.document)!;
  operationIDs.push(device.edit(9602));
  // What a device sends when the Bloom filter of the server wrongly says that
  // the server has the first change.
  await plan.deliver(
    device,
    session,
    Automerge.encodeSyncMessage({
      heads: Automerge.getHeads(device.document),
      need: [],
      have: [],
      changes: [Automerge.getLastLocalChange(device.document)!],
    }),
  );
  const reply = session.socket.sent.findLast(isSync)!;
  assert.deepEqual(
    Automerge.decodeSyncMessage(
      new Uint8Array(Buffer.from(reply.payload!, "base64url")),
    ).need,
    [Automerge.decodeChange(missing).hash],
  );
  assert.equal(await plan.syncUntilQuiet(device, session), null);
  for (const operationID of operationIDs)
    assert.equal(plan.serverHasOperation(operationID), true);
});

test("register conflicts are recorded only when their switch is on", async () => {
  const wcID = 9603;
  const needID = crypto.randomUUID();
  const wanted = (wantedQuantity: number) => ({
    type: "shared_plan.need.wanted_quantity.v1" as const,
    payload: { v: 1, wcID, needID, wantedQuantity },
  });
  for (const registerConflicts of [undefined, "false", "true"]) {
    const { plan, devices, syncBoth } = await twoDevices({
      registerConflicts,
    });
    devices[0]!.edit(wcID);
    devices[0]!.apply({
      type: "shared_plan.need.create.v1",
      payload: {
        v: 1,
        wcID,
        needID,
        requesterUserID: editorPublicID,
        wantedQuantity: 1,
      },
    });
    await syncBoth();
    assert.deepEqual(plan.conflictPaths(), { ledger: [], events: [] });

    // Two concurrent writes to one register.
    devices[0]!.apply(wanted(2));
    devices[1]!.apply(wanted(3));
    await syncBoth();
    const register =
      registerConflicts === "true"
        ? [`circles/${wcID}/needs/${needID}/wantedQuantity`]
        : [];
    assert.deepEqual(plan.conflictPaths(), {
      ledger: register,
      events: register,
    });

    // A removal against a concurrent edit is recorded in both positions, as
    // it was before the switch existed.
    devices[0]!.apply({
      type: "shared_plan.need.delete.v1",
      payload: { v: 1, wcID, needID },
    });
    devices[1]!.apply(wanted(4));
    await syncBoth();
    const both = [...register, `circles/${wcID}/needs/${needID}/presence`];
    assert.deepEqual(plan.conflictPaths(), { ledger: both, events: both });
  }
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

/** Every saved plan document in a JSON fixture. */
function documentsIn(
  value: unknown,
  path: string,
): Array<[string, Uint8Array]> {
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) =>
    /document$/i.test(key) && typeof child === "string"
      ? [[`${path}.${key}`, Buffer.from(child, "base64url")]]
      : documentsIn(child, `${path}.${key}`),
  );
}

function isSync(message: ServerMessage): boolean {
  return message.type === "sync";
}

class Device {
  readonly replicaID = crypto.randomUUID();
  document: Automerge.Doc<PlanDocument>;

  // generation: the membership generation that the bootstrap snapshot sent,
  // stored with the replica and presented on every upgrade.
  constructor(
    bytes: Uint8Array,
    readonly generation: number,
    readonly actorID = randomHex(16),
  ) {
    this.document = Automerge.load<PlanDocument>(bytes, {
      actor: this.actorID,
    });
  }

  edit(wcID: number): string {
    return this.apply({
      type: "shared_plan.circle.presence.v1",
      payload: { v: 1, wcID, state: "active" },
    });
  }

  apply(operation: Pick<PlanOperation, "type" | "payload">): string {
    const operationID = crypto.randomUUID();
    this.document = Automerge.change(
      this.document,
      { message: `operation:${operationID}` },
      (draft) =>
        applyPlanOperation(draft, operationID, {
          ...operation,
          actorUserID: editorPublicID,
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

/** A plan and two synced devices with open sessions. */
async function twoDevices(options: Parameters<typeof planFixture>[0] = {}) {
  const plan = await planFixture(options);
  const devices = [
    await plan.bootstrapDevice(),
    await plan.bootstrapDevice(),
  ] as const;
  const sessions = [
    await plan.connect(devices[0]),
    await plan.connect(devices[1]),
  ] as const;
  const syncBoth = async () => {
    for (const index of [0, 1, 0, 0, 1, 1] as const)
      assert.equal(
        await plan.syncUntilQuiet(devices[index], sessions[index]),
        null,
      );
    assert.deepEqual(
      Automerge.getHeads(devices[0].document),
      Automerge.getHeads(devices[1].document),
    );
  };
  await syncBoth();
  return { plan, devices, sessions, syncBoth };
}

async function planFixture(
  options: {
    requireGeneration?: boolean;
    events?: Sentry.ErrorEvent[];
    /** The saved document that the object finds in its storage. */
    stored?: Uint8Array;
    registerConflicts?: string;
    carryEdits?: string;
  } = {},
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
    COMINAVI_SHARED_PLAN_REGISTER_CONFLICTS_ENABLED: options.registerConflicts,
    COMINAVI_SHARED_PLAN_CARRY_EDITS_ENABLED: options.carryEdits,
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
  if (options.stored)
    storage
      .prepare("INSERT INTO plan_document VALUES (1, ?, 108, ?)")
      .run(planID, options.stored);
  let revision = 1;
  let requestNumber = 0;
  let trap: string | null = null;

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
    async bootstrapDevice(actorID?: string): Promise<Device> {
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
        actorID,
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
      await this.deliver(device, session, message);
      return true;
    },

    async deliver(
      device: Device,
      session: Session,
      message: Uint8Array,
    ): Promise<void> {
      const method = trap;
      trap = null;
      const original = method ? automergeHandle[method]! : null;
      if (method)
        automergeHandle[method] = function () {
          automergeHandle[method] = original!;
          Object.setPrototypeOf(this, borrowedHandle);
          throw new WebAssembly.RuntimeError("unreachable");
        };
      try {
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
        if (method)
          assert.equal(automergeHandle[method], original, "no trap occurred");
      } finally {
        if (method) automergeHandle[method] = original!;
      }
    },

    /** The first call of an Automerge handle method in the next frame traps. */
    trapNextFrame(method: string): void {
      trap = method;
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

    storedBytes(): Uint8Array {
      const row = storage
        .prepare("SELECT bytes FROM plan_document WHERE singleton = 1")
        .get() as { bytes: Uint8Array };
      return new Uint8Array(row.bytes);
    },

    dumpStorage(): Record<string, unknown[]> {
      return Object.fromEntries(
        storage
          .prepare("SELECT name FROM sqlite_schema WHERE type = 'table'")
          .all()
          .map(({ name }) => [
            String(name),
            storage.prepare(`SELECT * FROM ${name}`).all(),
          ]),
      );
    },

    // The D1 schema of this fixture has no event columns, so prepared events
    // stay in the storage of the object.
    conflictPaths(): { ledger: string[]; events: string[] } {
      const rows = (query: string) =>
        storage
          .prepare(query)
          .all()
          .flatMap(({ json }) => JSON.parse(String(json)) as unknown[]);
      const ledger = rows(
        "SELECT entries_json AS json FROM conflict_ledger_batches_v2 ORDER BY rowid",
      ) as Array<{ path: string[] }>;
      const events = rows(
        "SELECT events_json AS json FROM local_notification_event_batches_v3 ORDER BY rowid",
      ) as Array<{ eventType: string; payloadJSON: string }>;
      return {
        ledger: ledger.map(({ path }) => path.join("/")),
        events: events
          .filter(({ eventType }) => eventType === "shared_plan.conflict.v1")
          .map(({ payloadJSON }) =>
            (JSON.parse(payloadJSON) as { path: string[] }).path.join("/"),
          ),
      };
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
