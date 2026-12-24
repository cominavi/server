import * as Automerge from "@automerge/automerge";
import assert from "node:assert/strict";
import test from "node:test";
import { changeAncestry } from "../src/lib/server/plan-document";

type History = Parameters<typeof changeAncestry>[0];

/** Four devices that edit, and sometimes receive the edits of another one. */
function historyOf(edits: number): History {
  let seed = 7;
  const next = (bound: number) =>
    (seed = (seed * 48_271) % 2_147_483_647) % bound;
  const start = Automerge.from({ value: 0 }, "a".repeat(32));
  const devices = ["b", "c", "d", "e"].map((letter) =>
    Automerge.clone(start, { actor: letter.repeat(32) }),
  );
  for (let edit = 0; edit < edits; edit += 1) {
    const device = next(devices.length);
    if (next(3) === 0)
      devices[device] = Automerge.merge(
        devices[device]!,
        devices[(device + 1 + next(3)) % devices.length]!,
      );
    devices[device] = Automerge.change(devices[device]!, (draft) => {
      draft.value = edit;
    });
  }
  return Automerge.getChangesMetaSince(
    devices.reduce((all, device) => Automerge.merge(all, device)),
    [],
  );
}

test("the relation of two changes does not depend on the side or on earlier questions", () => {
  const history = historyOf(40);
  const hashes = history.map((change) => change.hash);
  // Independent of the code under test: the history lists a change after its
  // dependencies.
  const ancestors = new Map<string, Set<string>>();
  for (const { hash, deps } of history)
    ancestors.set(
      hash,
      new Set(deps.flatMap((one) => [one, ...ancestors.get(one)!])),
    );
  const isAfter = (hash: string, other: string) =>
    ancestors.get(hash)!.has(other);
  let concurrentPairs = 0;
  const shared = changeAncestry(history);
  for (const left of hashes)
    for (const right of hashes) {
      const expected =
        left !== right && !isAfter(left, right) && !isAfter(right, left);
      if (expected) concurrentPairs += 1;
      const fresh = changeAncestry(history);
      for (const graph of [fresh, shared]) {
        assert.equal(graph.concurrent(left, right), expected);
        assert.equal(graph.concurrent(right, left), expected);
      }
      for (const descendant of hashes)
        assert.equal(
          shared.descendsFromBoth(descendant, left, right),
          isAfter(descendant, left) && isAfter(descendant, right),
        );
      // Here the arrays of the two older changes may be absent.
      const youngest = hashes.at(-1)!;
      const other = changeAncestry(history);
      other.concurrent(youngest, hashes[0]!);
      assert.equal(
        other.descendsFromBoth(youngest, left, right),
        isAfter(youngest, left) && isAfter(youngest, right),
      );
    }
  assert.ok(concurrentPairs > 100, String(concurrentPairs));
  assert.throws(() => shared.concurrent(hashes[0]!, "0".repeat(64)));
  assert.throws(() => shared.concurrent("0".repeat(64), hashes[0]!));
});

test("one change against many needs a fixed number of walks on either side", () => {
  const history = historyOf(200);
  let reads = 0;
  const counted = history.map((change) => ({
    ...change,
    get deps() {
      reads += 1;
      return change.deps;
    },
  }));
  const [one, ...many] = counted.map((change) => change.hash).reverse();
  for (const side of ["left", "right"] as const) {
    const graph = changeAncestry(counted);
    reads = 0;
    for (const other of many)
      if (side === "left") graph.concurrent(one!, other);
      else graph.concurrent(other, one!);
    // One read for each change of a walk, and two walks towards the start.
    assert.ok(reads > 0 && reads <= 2 * history.length, `${side}: ${reads}`);
  }
});
