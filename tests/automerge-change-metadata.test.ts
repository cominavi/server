// The validator reads the history with `getChangesMetaSince` and does not
// decode the changes (documentChanges in src/lib/server/plan-document.ts).
// Both must state the same facts, also for a change that no client writes.
import * as Automerge from "@automerge/automerge";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { buildAlternatingHistory, loadBootstrap } from "./plan-history-fixture";

type Loose = Record<string, unknown>;
const actors = ["a".repeat(32), "b".repeat(32), "0123456789abcdef"] as const;

function assertSameFacts(document: Automerge.Doc<unknown>, name: string) {
  const metadata = Automerge.getChangesMetaSince(document, []);
  const decoded = Automerge.getAllChanges(document).map((bytes) =>
    Automerge.decodeChange(bytes),
  );
  assert.deepEqual(
    metadata.map((change) => ({
      hash: change.hash,
      actor: change.actor,
      deps: change.deps,
      startOp: change.startOp,
      operations: change.maxOp - change.startOp + 1,
    })),
    decoded.map((change) => ({
      hash: change.hash,
      actor: change.actor,
      deps: change.deps,
      startOp: change.startOp,
      operations: change.ops.length,
    })),
    name,
  );
  return metadata;
}

test("change metadata equals the decoded change for unusual changes", () => {
  let first = Automerge.from<Loose>({ map: {}, list: [1, 2, 3] }, actors[0]);
  assertSameFacts(first, "no message");
  first = Automerge.emptyChange(first);
  // The first change has five writes, so the empty one starts and ends there.
  const empty = assertSameFacts(first, "empty").at(-1)!;
  assert.deepEqual([empty.startOp, empty.maxOp], [6, 5]);
  first = Automerge.emptyChange(first, { message: "", time: 0 });
  assertSameFacts(first, "empty, no time, empty message");
  first = Automerge.change(first, { time: 0 }, (draft) => {
    draft.text = "東🙂e\u0301";
    draft.counter = new Automerge.Counter(3);
    draft.bytes = new Uint8Array([1, 2]);
    draft.date = new Date(5);
  });
  first = Automerge.change(first, (draft) => {
    (draft.counter as Automerge.Counter).increment(2);
    (draft.list as number[]).splice(0, 3, 9);
    Automerge.splice(draft, ["text"], 0, 2, "xyz");
    delete draft.map;
  });
  assertSameFacts(first, "every kind of write");

  let second = Automerge.clone(first, { actor: actors[1] });
  let third = Automerge.clone(first, { actor: actors[2] });
  for (let index = 0; index < 300; index += 1)
    second = Automerge.change(second, (draft) => {
      draft.value = index;
    });
  third = Automerge.change(third, (draft) => {
    draft.value = "third";
  });
  // An empty change that merges two heads.
  const merged = Automerge.emptyChange(Automerge.merge(second, third));
  assertSameFacts(merged, "one actor with many changes");

  // The last change arrives without the one before it, so it is held back.
  const missing = Automerge.getChanges(first, second);
  const [waiting] = Automerge.applyChanges(Automerge.clone(first), [
    ...missing.slice(0, 5),
    missing[6]!,
  ]);
  assert.equal(
    assertSameFacts(waiting, "missing dependency").length,
    Automerge.getAllChanges(first).length + 5,
  );
  assertSameFacts(
    Automerge.load(Automerge.save(waiting)),
    "missing dependency, stored",
  );
});

test("change metadata equals the decoded change for stored plans", () => {
  assertSameFacts(loadBootstrap(), "bootstrap");
  assertSameFacts(buildAlternatingHistory(), "10,000 changes");
  const names = readdirSync("tests/fixtures").filter((name) =>
    name.endsWith(".am"),
  );
  assert.ok(names.length > 0);
  for (const name of names)
    assertSameFacts(
      Automerge.load(new Uint8Array(readFileSync(`tests/fixtures/${name}`))),
      name,
    );
});
