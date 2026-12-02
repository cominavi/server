import * as Automerge from "@automerge/automerge";
import assert from "node:assert/strict";
import test from "node:test";
import { validatePlanMutation } from "../src/lib/server/plan-document";
import {
  alternatingHistoryOperations,
  buildAlternatingHistory,
  buildHistoryWithApplyPlanOperation,
  buildHistoryWithBackend,
  ceilingCandidate,
  validationContext,
} from "./plan-history-fixture";

// Correctness at the 10,000-operation ceiling. The wall-clock budget for the
// same validation lives in tests/perf (run with `pnpm test:perf`): timing
// assertions are not reliable while the default suite runs files in parallel.

test("the fast history builder writes exactly what applyPlanOperation writes", () => {
  const prefix = () => alternatingHistoryOperations(40);
  assert.deepEqual(
    Buffer.from(Automerge.save(buildHistoryWithBackend(prefix()))),
    Buffer.from(Automerge.save(buildHistoryWithApplyPlanOperation(prefix()))),
  );
});

test("an adversarial alternating history remains bounded at the 10,000-operation ceiling", async () => {
  const current = buildAlternatingHistory();
  assert.equal(Object.keys(current.operations).length, 9_999);
  const accepted = await validatePlanMutation(
    current,
    ceilingCandidate(current),
    validationContext(),
  );
  assert.equal(Object.keys(accepted.document.operations).length, 10_000);
  assert.equal(accepted.operations.length, 1);
  assert.equal(accepted.conflicts.length, 0);
});
