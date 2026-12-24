// The validator no longer builds a document with Automerge `fork_at` (see
// replayHistory in src/lib/server/plan-document.ts), and the Durable Object
// receives a frame on a fork of the stored document. These tests prove on
// generated histories that neither changed a result: each frame is validated
// by the current code and by the validator of 6376ca5
// (tests/reference/plan-document-6376ca5.ts), each in the call shape of its
// own Durable Object, and the two must agree on everything a caller can see:
// accepted or rejected, code, details, operations, conflicts and saved document.
//
// The old validator panics on some histories, and a panic damages the
// WebAssembly instance of the process, so `forkAtPanics` predicts it and the
// old validator does not run on such a frame.
import * as Automerge from "@automerge/automerge";
import assert from "node:assert/strict";
import test from "node:test";
import {
  applyPlanOperation,
  canonicalJSON,
  forkPlanDocument,
  type PlanDocument,
  type PlanMutationValidationContext,
  type PlanOperation,
  type ValidatedPlanMutation,
  validatePlanMutation,
} from "../src/lib/server/plan-document";
import type { SyncMetrics } from "../src/lib/server/plan-sync-diagnostics";
import { loadBootstrap, operationUUID, planID } from "./plan-history-fixture";
import * as reference from "./reference/plan-document-6376ca5";
import { forkAtPanics } from "./turn-taking-history";

type Doc = Automerge.Doc<PlanDocument>;

const users = [
  "00000000000000000000000000000001",
  "00000000000000000000000000000002",
  "00000000000000000000000000000003",
];
const outsider = "0000000000000000000000000000000f";
// Two devices for the first member, one for each other member.
const replicaOwners = [0, 0, 1, 2];
const circlePool = [7001, 7002, 7003];
const communicationKeys = ["meeting.place", "queue.state"];
const historyTime = 1_700_000_000;

class Random {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0;
  }
  next(): number {
    // mulberry32
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let value = this.state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  }
  int(bound: number): number {
    return Math.floor(this.next() * bound);
  }
  pick<T>(values: readonly T[]): T {
    return values[this.int(values.length)]!;
  }
  chance(probability: number): boolean {
    return this.next() < probability;
  }
}

function actorOf(replica: number): string {
  return (replica + 10).toString(16).padStart(2, "0").repeat(16);
}

function validationContext(replica: number): PlanMutationValidationContext {
  return {
    planID,
    comiketNo: 108,
    frameActorID: actorOf(replica),
    frameUserPublicID: users[replicaOwners[replica]!]!,
    actors: new Map(
      replicaOwners.map((owner, index) => [
        actorOf(index),
        {
          actorID: actorOf(index),
          userID: owner + 1,
          userPublicID: users[owner]!,
          replicaID: `33333333-3333-4333-8333-${index.toString(16).padStart(12, "0")}`,
          authVersion: 1,
          membershipEpoch: 1,
        },
      ]),
    ),
    activeMemberPublicIDs: new Set(users),
    membershipEpoch: 1,
  };
}

interface World {
  random: Random;
  /** False drops each edit that would make the old validator panic. */
  poison: boolean;
  /** The stored document of the Durable Object. */
  server: Uint8Array;
  replicas: Doc[];
  nextOperation: number;
  statistics: Statistics;
}

class Statistics {
  frames = 0;
  /** Frames that the old validator also judged. */
  compared = 0;
  comparedAccepted = 0;
  comparedRejected = 0;
  /** Compared, and a change of the frame did not extend the server heads. */
  comparedDiverged = 0;
  /** Compared, and the history has a redundant dependency. */
  comparedRedundant = 0;
  /** Frames on which the old validator would panic. */
  panics = 0;
  panicsAccepted = 0;
  deletionConflicts = 0;
  /** Conflicts that the Durable Object leaves out (the switch is off). */
  suppressedConflicts = 0;
  readonly rejections = new Map<string, number>();
}

function needUUID(circle: number, index: number): string {
  return `00000000-0000-4000-9000-${(circle * 16 + index).toString(16).padStart(12, "0")}`;
}

/** A random operation that a client could try on `document`. */
function randomOperation(
  random: Random,
  document: Doc,
  actorUserID: string,
): PlanOperation {
  const wcID = random.pick(circlePool);
  const circle = document.circles[String(wcID)];
  const needID = needUUID(wcID, random.int(3));
  const kind = random.int(circle ? 20 : 4);
  if (kind < 2)
    return {
      type: "shared_plan.circle.presence.v1",
      actorUserID,
      payload: { v: 1, wcID, state: "active" },
    };
  if (kind < 5)
    return {
      type: "shared_plan.circle.presence.v1",
      actorUserID,
      payload: { v: 1, wcID, state: random.chance(0.6) ? "removed" : "active" },
    };
  if (kind < 8)
    return {
      type: "shared_plan.need.create.v1",
      actorUserID,
      payload: random.chance(0.5)
        ? {
            v: 1,
            wcID,
            needID,
            requesterUserID: actorUserID,
            itemName: random.pick(["新刊セット", "既刊", "グッズ"]),
            unitPrice: random.chance(0.3) ? null : 500 * (1 + random.int(4)),
            wantedQuantity: 1 + random.int(3),
          }
        : {
            v: 1,
            wcID,
            needID,
            requesterUserID: random.pick(users),
            wantedQuantity: 1 + random.int(3),
          },
    };
  if (kind < 10)
    return {
      type: "shared_plan.need.delete.v1",
      actorUserID,
      payload: { v: 1, wcID, needID },
    };
  if (kind < 12)
    return {
      type: "shared_plan.need.wanted_quantity.v1",
      actorUserID,
      payload: { v: 1, wcID, needID, wantedQuantity: random.int(5) },
    };
  if (kind < 14)
    return {
      type: "shared_plan.need.buyer_allocation.v1",
      actorUserID,
      payload: {
        v: 1,
        wcID,
        needID,
        buyerUserID: random.pick(users),
        quantity: random.int(4),
      },
    };
  if (kind < 16)
    return {
      type: "shared_plan.need.fulfilled_quantity.v1",
      actorUserID,
      payload: { v: 1, wcID, needID, fulfilledQuantity: random.int(4) },
    };
  if (kind < 18) {
    const length = Array.from(circle?.memo ?? "").length;
    const index = random.int(length + 1);
    const deleteCount = random.int(Math.min(3, length - index) + 1);
    return {
      type: "shared_plan.circle.memo.splice.v1",
      actorUserID,
      payload: {
        v: 1,
        wcID,
        index,
        deleteCount,
        // One UTF-16 unit for each code point: the old code counted units. See
        // the memo tests in plan-document.test.ts for the other characters.
        text: random.pick(["東", "西A", "☔\uFE0F", "", "x y"]),
      },
    };
  }
  return {
    type: "shared_plan.circle.communication.set.v1",
    actorUserID,
    payload: {
      v: 1,
      wcID,
      key: random.pick(communicationKeys),
      value: random.pick(["東", "西", 3, true, null]),
    },
  };
}

/** Applies one legal operation as a client does; null when it is not legal. */
function tryEdit(world: World, replica: number): Doc | null {
  const { random } = world;
  // On a copy: the edit may be dropped.
  const document = Automerge.clone(world.replicas[replica]!, {
    actor: actorOf(replica),
  });
  const actorUserID = users[replicaOwners[replica]!]!;
  const operation = randomOperation(random, document, actorUserID);
  const operationID = operationUUID(world.nextOperation++);
  // A client that sees an unresolved delete-versus-edit conflict writes the
  // resolving form of the operation; the server decides for itself which
  // form it expects. Both forms are generated.
  const semanticResolution = random.chance(0.35);
  try {
    // With the old code: the current validator also accepts a repeated write of
    // a value that nothing contests in the register, on purpose (see the tests
    // of the shown value in plan-sync-membership-fence.test.ts).
    const edited = Automerge.change(
      document,
      { message: `operation:${operationID}`, time: historyTime },
      (draft) =>
        reference.applyPlanOperation(draft, operationID, operation, {
          semanticResolution,
        }),
    );
    return world.poison || !forkAtPanics(edited, Automerge.getHeads(edited))
      ? edited
      : null;
  } catch {
    return null;
  }
}

/** One change that no correct client makes; the server must reject it. */
function corruptEdit(world: World, replica: number): Doc {
  const { random } = world;
  const document = Automerge.clone(world.replicas[replica]!, {
    actor: actorOf(replica),
  });
  const actorUserID = users[replicaOwners[replica]!]!;
  const operationID = operationUUID(world.nextOperation++);
  const message = `operation:${operationID}`;
  const presence = (wcID: number): PlanOperation => ({
    type: "shared_plan.circle.presence.v1",
    actorUserID,
    payload: { v: 1, wcID, state: "active" },
  });
  const freshCircle = 8000 + world.nextOperation;
  switch (random.int(7)) {
    case 0:
      // Two operations in one change.
      return Automerge.change(document, { message }, (draft) => {
        applyPlanOperation(draft, operationID, presence(freshCircle));
        applyPlanOperation(
          draft,
          operationUUID(world.nextOperation++),
          presence(freshCircle + 1),
        );
      });
    case 1:
      // The change message names another operation.
      return Automerge.change(
        document,
        { message: `operation:${operationUUID(world.nextOperation++)}` },
        (draft) =>
          applyPlanOperation(draft, operationID, presence(freshCircle)),
      );
    case 2:
      // A write that the operation record does not describe.
      return Automerge.change(document, { message }, (draft) => {
        applyPlanOperation(draft, operationID, presence(freshCircle));
        draft.circles[String(freshCircle)]!.memo = "hidden";
      });
    case 3:
      // The record names another member as its author.
      return Automerge.change(document, { message }, (draft) =>
        applyPlanOperation(draft, operationID, {
          ...presence(freshCircle),
          actorUserID: users[(replicaOwners[replica]! + 1) % users.length]!,
        }),
      );
    case 4:
      // A buyer who is not a member of the plan.
      return Automerge.change(document, { message }, (draft) => {
        applyPlanOperation(draft, operationID, presence(freshCircle));
        const record = draft.operations[operationID]!;
        record.type = "shared_plan.need.buyer_allocation.v1";
        record.payload = {
          v: 1,
          wcID: freshCircle,
          needID: needUUID(1, 1),
          buyerUserID: outsider,
          quantity: 1,
        };
      });
    case 5:
      // A change without an operation record.
      return Automerge.change(document, { message }, (draft) => {
        draft.comiketNo = 109;
      });
    default:
      // A record that removes a circle that the change leaves active.
      return Automerge.change(document, { message }, (draft) => {
        applyPlanOperation(draft, operationID, presence(freshCircle));
        (draft.operations[operationID]!.payload as { state: string }).state =
          "removed";
      });
  }
}

/**
 * The changes and the content of saved bytes. The bytes themselves can differ
 * in the order of concurrent changes, which `fork_at` rearranged.
 */
function savedContent(saved: Uint8Array): unknown {
  const document = Automerge.load<PlanDocument>(saved);
  return {
    document,
    changes: Automerge.getChangesMetaSince(document, [])
      .map((change) => change.hash)
      .sort(),
  };
}

/** Everything that a caller of the validator can observe, as canonical JSON. */
interface Outcome {
  summary: string;
  result?: ValidatedPlanMutation;
  error?: { code?: string; details?: { reason?: string } };
  diagnostics: SyncMetrics;
}

async function observe(
  validate: typeof validatePlanMutation,
  current: Doc,
  candidate: Doc,
  context: PlanMutationValidationContext,
): Promise<Outcome> {
  const diagnostics: SyncMetrics = { stage: "validation" };
  try {
    const result = await validate(current, candidate, {
      ...context,
      diagnostics,
    });
    return {
      result,
      diagnostics,
      summary: canonicalJSON({
        heads: result.heads,
        documentHeads: headsOf(result.document),
        document: result.document,
        saved: savedContent(result.saved),
        operations: result.operations,
        conflicts: result.conflicts,
        diagnostics,
      }),
    };
  } catch (error) {
    // Each module has its own PlanDocumentError class, so compare the fields.
    // An error without a code is a defect, not a rejection.
    const { code, details } = error as NonNullable<Outcome["error"]>;
    if (code === undefined) throw error;
    return {
      error: { code, details },
      diagnostics,
      summary: canonicalJSON({ code, details, diagnostics }),
    };
  }
}

/** The first sync message of `replica` that changes the stored document. */
function changingMessage(
  stored: Uint8Array,
  replica: Doc,
): { state: Automerge.SyncState; message: Uint8Array } {
  let server = Automerge.load<PlanDocument>(stored);
  let client = Automerge.clone(replica);
  let serverState = Automerge.initSyncState();
  let clientState = Automerge.initSyncState();
  const before = headsOf(server);
  for (let round = 0; round < 12; round += 1) {
    let message: Uint8Array | null;
    [clientState, message] = Automerge.generateSyncMessage(client, clientState);
    if (message) {
      const state = serverState;
      [server, serverState] = Automerge.receiveSyncMessage(
        server,
        serverState,
        message,
      );
      if (headsOf(server) !== before) return { state, message };
    }
    [serverState, message] = Automerge.generateSyncMessage(server, serverState);
    if (message)
      [client, clientState] = Automerge.receiveSyncMessage(
        client,
        clientState,
        message,
      );
  }
  throw new Error("The sync exchange did not deliver the pending changes.");
}

function headsOf(document: Doc): string {
  return Automerge.getHeads(document).slice().sort().join();
}

/** Sends everything that the server lacks from one replica, as one frame. */
async function push(world: World, replica: number): Promise<void> {
  const { statistics } = world;
  const load = () => Automerge.load<PlanDocument>(world.server);
  const merged = Automerge.merge(load(), world.replicas[replica]!);
  if (headsOf(merged) === headsOf(load())) return;
  const { state, message } = changingMessage(
    world.server,
    world.replicas[replica]!,
  );
  const context = validationContext(replica);

  // As the Durable Object calls the validator now: `current` is the stored
  // document, `candidate` is a fork of it that received the message.
  const current = load();
  const [candidate] = Automerge.receiveSyncMessage(
    forkPlanDocument(current),
    state,
    message,
  );
  const off = await observe(validatePlanMutation, current, candidate, {
    ...context,
    suppressRegisterConflicts: true,
  });
  const on = await observe(validatePlanMutation, current, candidate, context);
  assert.deepEqual(on.result?.saved, off.result?.saved);
  assert.deepEqual(on.error, off.error);
  assert.equal(headsOf(current), headsOf(load()));

  // As it did in 6376ca5: `candidate` came from the handle of `current`, so
  // `current` was out of date.
  const stale = load();
  const [advanced] = Automerge.receiveSyncMessage(stale, state, message);
  // The message can have fewer changes than the replica: its Bloom filter
  // has false positives.
  const received = Automerge.getChanges(stale, advanced);
  const panics =
    forkAtPanics(advanced, Automerge.getHeads(stale)) ||
    received.some((change) =>
      forkAtPanics(advanced, Automerge.decodeChange(change).deps),
    );

  statistics.frames += 1;
  if (panics) {
    statistics.panics += 1;
    if (off.result) statistics.panicsAccepted += 1;
    // No old result to compare with. The replay must still be the document
    // that a view of the same heads shows.
    const replayed = forkPlanDocument(stale);
    assert.equal(headsOf(replayed), headsOf(stale));
    assert.equal(canonicalJSON(replayed), canonicalJSON(load()));
    assert.equal(
      canonicalJSON(savedContent(Automerge.save(replayed))),
      canonicalJSON(savedContent(world.server)),
    );
  } else {
    const old = reference.validatePlanMutation as typeof validatePlanMutation;
    assert.equal(
      off.summary,
      (await observe(old, stale, advanced, context)).summary,
    );
    // With the switch on, the conflicts are those that 6376ca5 reports for
    // two documents that do not share a handle, as its unit tests did.
    const [separate] = Automerge.applyChanges(load(), received);
    assert.equal(
      on.summary,
      (await observe(old, load(), separate, context)).summary,
    );
    statistics.compared += 1;
    if (off.result) statistics.comparedAccepted += 1;
    else statistics.comparedRejected += 1;
    if (off.diagnostics.sequential === false) statistics.comparedDiverged += 1;
    if (hasRedundantDependency(advanced)) statistics.comparedRedundant += 1;
  }

  if (off.result) {
    statistics.deletionConflicts += off.result.conflicts.length;
    statistics.suppressedConflicts +=
      on.result!.conflicts.length - off.result.conflicts.length;
    world.server = off.result.saved;
  } else {
    const reason = `${off.error!.code}/${off.error!.details?.reason ?? "-"}`;
    statistics.rejections.set(
      reason,
      (statistics.rejections.get(reason) ?? 0) + 1,
    );
    // The client keeps a rejected branch aside and starts again from the
    // server document.
    world.replicas[replica] = Automerge.clone(load(), {
      actor: actorOf(replica),
    });
  }
}

function pull(world: World, replica: number): void {
  world.replicas[replica] = Automerge.merge(
    world.replicas[replica]!,
    Automerge.load<PlanDocument>(world.server),
  );
}

function hasRedundantDependency(document: Doc): boolean {
  const changes = new Map(
    Automerge.getChangesMetaSince(document, []).map((change) => [
      change.hash,
      change.deps,
    ]),
  );
  const isAncestor = (ancestor: string, of: string): boolean => {
    const seen = new Set<string>();
    const pending = [...changes.get(of)!];
    while (pending.length > 0) {
      const hash = pending.pop()!;
      if (hash === ancestor) return true;
      if (seen.has(hash)) continue;
      seen.add(hash);
      pending.push(...changes.get(hash)!);
    }
    return false;
  };
  return Array.from(changes.values()).some((deps) =>
    deps.some((left) =>
      deps.some((right) => left !== right && isAncestor(left, right)),
    ),
  );
}

async function runHistory(
  seed: number,
  steps: number,
  statistics: Statistics,
): Promise<void> {
  const random = new Random(seed);
  const bootstrap = loadBootstrap();
  const world: World = {
    random,
    poison: seed % 2 === 0,
    server: Automerge.save(bootstrap),
    replicas: replicaOwners.map((_, index) =>
      Automerge.clone(bootstrap, { actor: actorOf(index) }),
    ),
    nextOperation: 0x100000 + seed * 0x1000,
    statistics,
  };
  for (let step = 0; step < steps; step += 1) {
    const replica = random.int(world.replicas.length);
    // An online device: it has every edit of the others before its own.
    if (random.chance(0.4)) {
      pull(world, replica);
      const edited = tryEdit(world, replica);
      if (edited) world.replicas[replica] = edited;
      await push(world, replica);
      continue;
    }
    // A burst of edits: sometimes one, sometimes an offline backlog.
    const edits = random.chance(0.25) ? 4 + random.int(8) : 1 + random.int(2);
    for (let edit = 0; edit < edits; edit += 1) {
      const edited = tryEdit(world, replica);
      if (edited) world.replicas[replica] = edited;
    }
    if (random.chance(0.08)) {
      const corrupt = corruptEdit(world, replica);
      if (world.poison || !forkAtPanics(corrupt, Automerge.getHeads(corrupt)))
        world.replicas[replica] = corrupt;
    }
    // Most devices stay offline for a few steps, so branches diverge.
    if (random.chance(0.45)) {
      await push(world, replica);
      // A lost acknowledgement: the device does not see the server document.
      if (random.chance(0.8)) pull(world, replica);
    }
  }
  for (let replica = 0; replica < world.replicas.length; replica += 1) {
    await push(world, replica);
    pull(world, replica);
  }
}

// More histories: COMINAVI_EQUIVALENCE_SEEDS=500 pnpm test:agent plan-document-equivalence
test("every frame of generated histories gets the result of the old validator", async (t) => {
  const seeds = Number(process.env.COMINAVI_EQUIVALENCE_SEEDS ?? 10);
  const firstSeed = Number(process.env.COMINAVI_EQUIVALENCE_FIRST_SEED ?? 1);
  const steps = Number(process.env.COMINAVI_EQUIVALENCE_STEPS ?? 30);
  const total = new Statistics();
  for (let seed = firstSeed; seed < firstSeed + seeds; seed += 1) {
    try {
      await runHistory(seed, steps, total);
    } catch (error) {
      throw new Error(`seed ${seed}: ${String(error)}`, { cause: error });
    }
  }
  t.diagnostic(
    JSON.stringify({
      ...total,
      rejections: Object.fromEntries(total.rejections),
    }),
  );
  if (process.env.COMINAVI_EQUIVALENCE_SEEDS !== undefined) return;
  // The default run must reach the paths that this proof is about.
  assert.ok(total.comparedAccepted >= 60, `${total.comparedAccepted}`);
  assert.ok(total.comparedRejected >= 10, `${total.comparedRejected}`);
  assert.ok(total.comparedDiverged >= 25, `${total.comparedDiverged}`);
  assert.ok(total.comparedRedundant >= 25, `${total.comparedRedundant}`);
  assert.ok(total.panicsAccepted >= 10, `${total.panicsAccepted}`);
  assert.ok(total.deletionConflicts >= 10, `${total.deletionConflicts}`);
  assert.ok(total.suppressedConflicts >= 10, `${total.suppressedConflicts}`);
});
