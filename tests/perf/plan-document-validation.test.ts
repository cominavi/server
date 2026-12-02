import * as Automerge from "@automerge/automerge";
import assert from "node:assert/strict";
import test from "node:test";
import {
  applyPlanOperation,
  validatePlanMutation,
} from "../../src/lib/server/plan-document";
import {
  activeCircleDocument,
  actorID,
  buildAlternatingHistory,
  ceilingCandidate,
  operationUUID,
  userID,
  validationContext,
} from "../plan-history-fixture";

// Opt-in wall-clock budgets (`pnpm test:perf`, serial). Correctness for the
// same scenarios runs in the default suite:
// tests/plan-document-operation-ceiling.test.ts and the "1,001-change offline
// frame" test in tests/plan-document.test.ts.

test("validating one change on a 10,000-operation alternating history stays within budget", async (t) => {
  const current = buildAlternatingHistory();
  const candidate = ceilingCandidate(current);
  const started = performance.now();
  const accepted = await validatePlanMutation(
    current,
    candidate,
    validationContext(),
  );
  const elapsed = performance.now() - started;
  t.diagnostic(
    `10,000-operation alternating validation: ${elapsed.toFixed(1)}ms`,
  );
  assert.equal(Object.keys(accepted.document.operations).length, 10_000);
  const maximumElapsed = process.env.CI ? 15_000 : 5_000;
  assert.ok(
    elapsed < maximumElapsed,
    `10,000-operation validation took ${elapsed}ms (limit ${maximumElapsed}ms)`,
  );
});

test("an unsplittable 1,001-change offline frame is rejected within budget", async (t) => {
  const current = activeCircleDocument();
  let candidate = Automerge.clone(current, { actor: actorID });
  for (let index = 0; index < 1_001; index += 1) {
    candidate = Automerge.change(candidate, (draft) =>
      applyPlanOperation(draft, operationUUID(40_000 + index), {
        type: "shared_plan.circle.communication.set.v1",
        actorUserID: userID,
        payload: {
          v: 1,
          wcID: 9001,
          key: "offline.batch",
          value: index % 2 === 0 ? "東" : "西",
        },
      }),
    );
  }
  const started = performance.now();
  await assert.rejects(
    validatePlanMutation(current, candidate, validationContext()),
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "plan_sync_backlog_limit",
  );
  const elapsed = performance.now() - started;
  t.diagnostic(`1,001-change preflight rejection: ${elapsed.toFixed(1)}ms`);
  assert.ok(
    elapsed < 500,
    `1,001-change preflight rejection took ${elapsed}ms`,
  );
});
