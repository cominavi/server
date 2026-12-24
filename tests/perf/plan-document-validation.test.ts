import * as Automerge from "@automerge/automerge";
import assert from "node:assert/strict";
import test from "node:test";
import {
  applyPlanOperation,
  type PlanDocument,
  validatePlanMutation,
} from "../../src/lib/server/plan-document";
import {
  activeCircleDocument,
  actorID,
  alternatingHistoryOperations,
  buildAlternatingHistory,
  buildHistoryWithBackend,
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

test("validating a frame of parent resolutions stays within budget", async (t) => {
  const presence = (
    document: Automerge.Doc<PlanDocument>,
    index: number,
    wcID: number,
  ) =>
    Automerge.change(document, (draft) =>
      applyPlanOperation(draft, operationUUID(index), {
        type: "shared_plan.circle.presence.v1",
        actorUserID: userID,
        payload: { v: 1, wcID, state: "active" },
      }),
    );
  let current = buildHistoryWithBackend(alternatingHistoryOperations(400));
  let peer = Automerge.clone(current, { actor: "d".repeat(32) });
  for (let index = 0; index < 30; index += 1) {
    current = presence(current, 50_000 + index, 100 + index);
    peer = presence(peer, 51_000 + index, 100 + index);
  }
  current = Automerge.merge(current, peer);
  let candidate = Automerge.clone(current, { actor: actorID });
  for (let index = 0; index < 30; index += 1) {
    const operationID = operationUUID(52_000 + index);
    candidate = Automerge.change(
      candidate,
      { message: `operation:${operationID}` },
      (draft) =>
        applyPlanOperation(draft, operationID, {
          type: "shared_plan.circle.resolve_parent.v1",
          actorUserID: userID,
          payload: {
            v: 1,
            wcID: 100 + index,
            selectedParentOperationID: operationUUID(50_000 + index),
            state: "active",
            nestedResolutions: [],
          },
        }),
    );
  }
  assert.ok(Object.keys(current.operations).length > 1_200);
  const started = performance.now();
  const accepted = await validatePlanMutation(
    current,
    candidate,
    validationContext(),
  );
  const elapsed = performance.now() - started;
  t.diagnostic(`parent resolutions: ${elapsed.toFixed(1)}ms`);
  assert.equal(accepted.operations.length, 30);
  const maximumElapsed = process.env.CI ? 15_000 : 5_000;
  assert.ok(
    elapsed < maximumElapsed,
    `parent resolutions took ${elapsed}ms (limit ${maximumElapsed}ms)`,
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
