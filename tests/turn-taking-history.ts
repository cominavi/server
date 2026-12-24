import * as Automerge from "@automerge/automerge";
import {
  applyPlanOperation,
  type PlanDocument,
} from "../src/lib/server/plan-document";
import { actorID, loadBootstrap, operationUUID } from "./plan-history-fixture";

// The history of two devices that edit in turn, each after it received the
// edit of the other. From the third edit on, a change depends on the head and
// on the device's own previous change, which is an ancestor of the head.
// Automerge 3.2.6 `fork_at` panics on it when the ancestor is listed first.
// The dependencies are sorted by hash, so that is the case for about half of
// such changes. Not a test file.

export const turnTakingFixture = "tests/fixtures/automerge-turn-taking.am";

export const turnTakingDevices = [
  { actor: actorID, user: "0123456789abcdef0123456789abcdef" },
  {
    actor: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    user: "22222222222222222222222222222222",
  },
] as const;

/**
 * The shortest such history that makes `fork_at` panic: device 0 edits,
 * device 1 edits, device 0 edits. The bytes are always the same, and
 * `turnTakingFixture` contains them for the iOS tests.
 */
export function turnTakingHistory(): Automerge.Doc<PlanDocument> {
  // The change time decides the hashes, so it selects the order.
  for (let time = 1_700_000_000; ; time += 1) {
    let document = loadBootstrap();
    const hashes: string[] = [];
    for (let turn = 0; turn < 3; turn += 1) {
      const { actor, user } = turnTakingDevices[turn % 2]!;
      const operationID = operationUUID(700 + turn);
      document = Automerge.change(
        Automerge.clone(document, { actor }),
        { message: `operation:${operationID}`, time },
        (draft) =>
          applyPlanOperation(draft, operationID, {
            type: "shared_plan.circle.presence.v1",
            actorUserID: user,
            payload: { v: 1, wcID: 9700 + turn, state: "active" },
          }),
      );
      const { deps, hash } = Automerge.decodeChange(
        Automerge.getLastLocalChange(document)!,
      );
      if (turn === 2 && deps[0] === hashes[0] && deps[1] === hashes[1])
        return document;
      hashes.push(hash);
    }
  }
}

/**
 * True when Automerge 3.2.6 `fork_at(heads)` panics: its depth-first walk
 * marks a change as seen when it takes it from the stack, not when it puts it
 * there, so it can collect one change twice.
 */
export function forkAtPanics(
  document: Automerge.Doc<PlanDocument>,
  heads: readonly string[],
): boolean {
  const dependencies = new Map(
    Automerge.getChangesMetaSince(document, []).map((change) => [
      change.hash,
      change.deps,
    ]),
  );
  const seen = new Set(heads);
  const collected = new Set<string>();
  const stack = heads.slice();
  while (stack.length > 0) {
    const hash = stack.pop()!;
    if (collected.has(hash)) return true;
    collected.add(hash);
    seen.add(hash);
    for (const dependency of dependencies.get(hash)!)
      if (!seen.has(dependency)) stack.push(dependency);
  }
  return false;
}
