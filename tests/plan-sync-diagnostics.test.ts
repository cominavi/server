import type { ErrorEvent } from "@sentry/cloudflare";
import assert from "node:assert/strict";
import test from "node:test";
import {
  PlanSyncDiagnostics,
  scrubPlanSyncEvent,
} from "../src/lib/server/plan-sync-diagnostics";
import { planSyncErrorEnvelope } from "../src/lib/server/sync-protocol";

test("sync rejection correlates with the SDK event without leaking payload or scope", () => {
  const events: ErrorEvent[] = [];
  const reporter = new PlanSyncDiagnostics((event) => {
    events.push(event);
    return "a".repeat(32);
  });
  const error = planSyncErrorEnvelope("invalid_plan_operation", {
    supportCode: "SP-OP-302",
    reason: "SECRET",
    payload: "SECRET",
  });
  const metrics = {
    stage: "validation",
    seq: 5,
    dependencies: 2,
    changes: 3,
    operation: "shared_plan.need.fulfilled_quantity.v1",
    sequential: false,
  } as const;
  assert.equal(reporter.report(metrics, error, 0), "a".repeat(32));
  assert.equal(reporter.report(metrics, error, 500), undefined);
  assert.equal(reporter.report(metrics, error, 61000), "a".repeat(32));
  assert.equal(events.length, 2);
  const event = events[1]!;
  const cleaned = scrubPlanSyncEvent({
    ...event,
    request: { url: "SECRET" },
    user: { id: "SECRET" },
    extra: { token: "SECRET" },
    breadcrumbs: [{ message: "SECRET" }],
    tags: { ...event.tags, plan: "SECRET" },
    contexts: { plan_sync: { ...event.contexts!.plan_sync, memo: "SECRET" } },
  });
  assert.ok(!JSON.stringify(cleaned).includes("SECRET"));
  assert.deepEqual(cleaned.fingerprint, [
    "shared-plan-sync",
    "validation",
    error.code,
    "SP-OP-302",
  ]);
  assert.deepEqual(cleaned.contexts?.plan_sync, {
    seq: 5,
    dependencies: 2,
    changes: 3,
    operation: metrics.operation,
    sequential: false,
    protocol: 1,
    suppressed: 1,
    retryable: false,
  });
});

test("unknown values and uncaught SDK errors cannot include raw data", () => {
  const cleaned = scrubPlanSyncEvent({
    type: undefined,
    message: "SECRET",
    exception: { values: [{ type: "SECRET", value: "SECRET" }] },
    tags: { code: "SECRET", support_code: "SECRET", stage: "SECRET" },
    contexts: { plan_sync: { operation: "SECRET", seq: "SECRET" } },
  });
  assert.ok(!JSON.stringify(cleaned).includes("SECRET"));
  assert.equal(cleaned.tags?.code, "unhandled");
  const broken = new PlanSyncDiagnostics(() => {
    throw new Error("unavailable");
  });
  assert.equal(
    broken.report(
      { stage: "reply" },
      planSyncErrorEnvelope("invalid_sync_frame"),
    ),
    undefined,
  );
});

test("runtime exceptions retain build coordinates without a raw stack or message", () => {
  const event = scrubPlanSyncEvent({
    type: undefined,
    release: "test-build",
    exception: {
      values: [
        {
          type: "TypeError",
          value: "SECRET",
          stacktrace: {
            frames: [
              { filename: "SECRET", function: "SECRET", lineno: 22, colno: 43 },
            ],
          },
        },
      ],
    },
  });
  assert.ok(!JSON.stringify(event).includes("SECRET"));
  assert.equal(event.contexts?.plan_sync?.errorType, "TypeError");
  assert.equal(event.contexts?.plan_sync?.line, 22);
  assert.equal(event.contexts?.plan_sync?.column, 43);
  assert.equal(event.release, "test-build");
});
