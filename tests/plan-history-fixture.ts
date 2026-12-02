import * as Automerge from "@automerge/automerge";
import { readFileSync } from "node:fs";
import {
  applyPlanOperation,
  type PlanDocument,
  type PlanOperation,
} from "../src/lib/server/plan-document";

// Shared by the default correctness test and the opt-in performance lane for
// the 10,000-operation adversarial history. Not a test file itself: the test
// globs only match `*.test.ts`.

export const planID = "11111111-1111-4111-8111-111111111111";
export const actorID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
export const userID = "0123456789abcdef0123456789abcdef";
const replicaID = "33333333-3333-4333-8333-333333333333";

// A fixed change timestamp keeps the history byte-deterministic, which is what
// lets the fast builder be proven equivalent to the Automerge.change path.
const historyTime = 1_700_000_000;
const alternatingCycles = 3_332;
const firstHistoryOperationIndex = 20_000;

export function operationUUID(index: number): string {
  return `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
}

export function loadBootstrap(): Automerge.Doc<PlanDocument> {
  const fixture = JSON.parse(
    readFileSync("tests/fixtures/automerge-bootstrap-v1.json", "utf8"),
  ) as { document: string };
  return Automerge.clone(
    Automerge.load<PlanDocument>(
      Uint8Array.from(Buffer.from(fixture.document, "base64url")),
    ),
    { actor: actorID },
  );
}

export function validationContext() {
  return {
    planID,
    comiketNo: 108,
    frameActorID: actorID,
    frameUserPublicID: userID,
    actors: new Map([
      [
        actorID,
        {
          actorID,
          userID: 1,
          userPublicID: userID,
          replicaID,
          authVersion: 1,
          membershipEpoch: 1,
        },
      ],
    ]),
    activeMemberPublicIDs: new Set([userID]),
    membershipEpoch: 1,
  };
}

/** One active circle: the starting point of the alternating history. */
export function activeCircleDocument(): Automerge.Doc<PlanDocument> {
  return Automerge.change(loadBootstrap(), { time: historyTime }, (draft) =>
    applyPlanOperation(draft, operationUUID(1), {
      type: "shared_plan.circle.presence.v1",
      actorUserID: userID,
      payload: { v: 1, wcID: 9001, state: "active" },
    }),
  );
}

/**
 * The adversarial history: every cycle removes and re-adds the same circle and
 * flips one communication register, so one register accumulates thousands of
 * superseded writes. Two trailing writes bring the total to 9,999 operations.
 */
export function* alternatingHistoryOperations(
  cycles = alternatingCycles,
  trailing: readonly string[] = ["中央", "北"],
): Generator<[operationID: string, operation: PlanOperation]> {
  let operationIndex = firstHistoryOperationIndex;
  for (let cycle = 0; cycle < cycles; cycle += 1) {
    yield [
      operationUUID(operationIndex++),
      {
        type: "shared_plan.circle.presence.v1",
        actorUserID: userID,
        payload: { v: 1, wcID: 9001, state: "removed" },
      },
    ];
    yield [
      operationUUID(operationIndex++),
      {
        type: "shared_plan.circle.presence.v1",
        actorUserID: userID,
        payload: { v: 1, wcID: 9001, state: "active" },
      },
    ];
    yield [
      operationUUID(operationIndex++),
      {
        type: "shared_plan.circle.communication.set.v1",
        actorUserID: userID,
        payload: {
          v: 1,
          wcID: 9001,
          key: "meeting.place",
          value: cycle % 2 === 0 ? "東" : "西",
        },
      },
    ];
  }
  for (const value of trailing)
    yield [
      operationUUID(operationIndex++),
      {
        type: "shared_plan.circle.communication.set.v1",
        actorUserID: userID,
        payload: { v: 1, wcID: 9001, key: "meeting.place", value },
      },
    ];
}

/** Reference builder: one Automerge.change + applyPlanOperation per operation. */
export function buildHistoryWithApplyPlanOperation(
  operations: Iterable<[string, PlanOperation]>,
): Automerge.Doc<PlanDocument> {
  let current = activeCircleDocument();
  for (const [operationID, operation] of operations)
    current = Automerge.change(current, { time: historyTime }, (draft) =>
      applyPlanOperation(draft, operationID, operation),
    );
  return current;
}

/**
 * Fast builder: writes the same Automerge ops that applyPlanOperation writes
 * for presence and communication operations, but through the low-level handle.
 * Automerge.change re-materialises the 10,000-key `operations` map after every
 * change, which made the reference builder take ~40s for this history; the
 * handle path skips that and builds it in a few seconds.
 *
 * The default suite asserts that both builders produce byte-identical saved
 * documents for a prefix of the history, so this cannot drift silently from
 * applyPlanOperation's write semantics.
 */
export function buildHistoryWithBackend(
  operations: Iterable<[string, PlanOperation]>,
): Automerge.Doc<PlanDocument> {
  const handle = Automerge.getBackend(
    Automerge.clone(activeCircleDocument(), { actor: actorID }),
  );
  const circles = objectID(handle.get("_root", "circles"));
  const operationsMap = objectID(handle.get("_root", "operations"));
  for (const [operationID, operation] of operations) {
    const payload = operation.payload;
    const circle = objectID(handle.get(circles, String(payload.wcID)));
    switch (operation.type) {
      case "shared_plan.circle.presence.v1":
        handle.putObjectFromHydrate(circle, "presence", {
          state: payload.state,
          operationID,
        });
        break;
      case "shared_plan.circle.communication.set.v1":
        handle.putObject(
          objectID(handle.get(circle, "communicationState")),
          String(payload.key),
          String(payload.value),
        );
        break;
      default:
        throw new Error(`fast builder does not support ${operation.type}`);
    }
    const stored = handle.putObjectFromHydrate(operationsMap, operationID, {});
    handle.putObject(stored, "type", operation.type);
    handle.putObject(stored, "actorUserID", operation.actorUserID);
    const storedPayload = handle.putObjectFromHydrate(stored, "payload", {});
    for (const [key, value] of Object.entries(payload)) {
      if (typeof value === "number")
        handle.put(storedPayload, key, value, "int");
      else handle.putObject(storedPayload, key, String(value));
    }
    handle.commit(null, historyTime);
  }
  return Automerge.load<PlanDocument>(handle.save(), { actor: actorID });
}

/** The full 9,999-operation history, ready for a 10,000th candidate change. */
export function buildAlternatingHistory(): Automerge.Doc<PlanDocument> {
  return buildHistoryWithBackend(alternatingHistoryOperations());
}

function nextOperationIndex(): number {
  return firstHistoryOperationIndex + alternatingCycles * 3 + 2;
}

function objectID(value: unknown): string {
  if (typeof value !== "string")
    throw new Error("expected an Automerge object ID");
  return value;
}

/** The 10,000th operation, bound to its change by the semantic message. */
export function ceilingCandidate(
  current: Automerge.Doc<PlanDocument>,
): Automerge.Doc<PlanDocument> {
  const candidateOperationID = operationUUID(nextOperationIndex());
  return Automerge.change(
    current,
    { message: `operation:${candidateOperationID}` },
    (draft) =>
      applyPlanOperation(draft, candidateOperationID, {
        type: "shared_plan.circle.communication.set.v1",
        actorUserID: userID,
        payload: { v: 1, wcID: 9001, key: "meeting.place", value: "南" },
      }),
  );
}
