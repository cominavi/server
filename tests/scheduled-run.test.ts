import assert from "node:assert/strict";
import test from "node:test";
import {
  describeError,
  scrubBoundValuesFromSentryEvent,
} from "../src/lib/server/error-description";
import {
  reportScheduledRun,
  resetScheduledReportThrottleForTests,
  runScheduledTasks,
  scheduledMonitorConfig,
  shouldSendTaskFailure,
  type ScheduledRunOutcome,
} from "../src/lib/server/scheduled-run";

test("a scheduled run finishes every task, reports once, and still fails when a task failed", async () => {
  const finished: string[] = [];
  let releaseSlow!: () => void;
  const slow = new Promise<void>((resolve) => {
    releaseSlow = resolve;
  });
  const outcomes: ScheduledRunOutcome[] = [];
  const clock = [1_000, 1_250];

  const run = runScheduledTasks(
    "*/2 * * * *",
    {
      rejects: async () => {
        throw new Error("task rejected");
      },
      throws: () => {
        throw new TypeError("task threw before it returned a promise");
      },
      slow: async () => {
        await slow;
        finished.push("slow");
      },
      fast: async () => {
        finished.push("fast");
      },
    },
    (outcome) => outcomes.push(outcome),
    () => clock.shift()!,
  );
  // The two failures have already settled. The run must wait for `slow`.
  const early = await Promise.race([
    run.then(
      () => "settled",
      () => "settled",
    ),
    new Promise((resolve) => setImmediate(() => resolve("pending"))),
  ]);
  assert.equal(early, "pending");
  assert.equal(outcomes.length, 0);
  releaseSlow();

  await assert.rejects(run, (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.message, "Scheduled tasks failed: rejects, throws");
    assert.equal(error.errors.length, 2);
    return true;
  });
  assert.deepEqual(finished, ["fast", "slow"]);
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0]!.cron, "*/2 * * * *");
  assert.equal(outcomes[0]!.durationMs, 250);
  assert.equal(outcomes[0]!.tasks, 4);
  assert.deepEqual(
    outcomes[0]!.failures.map((failure) => failure.task),
    ["rejects", "throws"],
  );
});

test("a clean scheduled run resolves, and a failing reporter does not change the outcome", async () => {
  let reports = 0;
  await runScheduledTasks(
    "*/2 * * * *",
    { one: async () => 1, two: async () => 2 },
    (outcome) => {
      reports += 1;
      assert.deepEqual(outcome.failures, []);
      throw new Error("telemetry is down");
    },
  );
  assert.equal(reports, 1);
});

test("the default report writes one structured line per run and one per failed task", () => {
  const lines: Array<{ level: string; value: unknown }> = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (value: unknown) => lines.push({ level: "log", value });
  console.error = (value: unknown) => lines.push({ level: "error", value });
  try {
    // No Sentry client exists in a test process: the capture and the
    // check-in must be silent no-ops.
    reportScheduledRun({
      cron: "*/2 * * * *",
      durationMs: 1_500,
      tasks: 11,
      failures: [{ task: "push_enqueue", error: new RangeError("D1 said no") }],
    });
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
  assert.deepEqual(lines, [
    {
      level: "log",
      value: {
        event: "scheduled_run",
        cron: "*/2 * * * *",
        ok: false,
        tasks: 11,
        failed: ["push_enqueue"],
        durationMs: 1_500,
      },
    },
    {
      level: "error",
      value: {
        event: "scheduled_task_failed",
        task: "push_enqueue",
        errorType: "RangeError",
        message: "D1 said no",
      },
    },
  ]);
});

test("a failed query is described without its bound values, in the log and in Sentry", () => {
  // Drizzle's message format. The values can be tokens or names.
  const failed = new Error(
    'Failed query: update "push_devices" set "token" = ? where "id" = ?\nparams: apns-device-token,7',
    { cause: new Error("D1_ERROR: database is locked") },
  );
  assert.deepEqual(describeError(failed), {
    errorType: "Error",
    message:
      'Failed query: update "push_devices" set "token" = ? where "id" = ?; cause: D1_ERROR: database is locked',
  });
  assert.deepEqual(describeError("a thrown string with a secret"), {
    errorType: "string",
    message: "non-error value",
  });

  const event = scrubBoundValuesFromSentryEvent({
    message: failed.message,
    exception: {
      values: [{ value: failed.message }, { value: "D1_ERROR: locked" }, {}],
    },
  });
  assert.doesNotMatch(JSON.stringify(event), /apns-device-token/);
  assert.equal(event.exception.values[1]!.value, "D1_ERROR: locked");
});

test("a task that keeps failing sends one Sentry event per half hour, per task", () => {
  resetScheduledReportThrottleForTests();
  const start = 1_800_000_000_000;
  assert.equal(shouldSendTaskFailure("push_enqueue", start), true);
  assert.equal(shouldSendTaskFailure("push_enqueue", start + 120_000), false);
  assert.equal(
    shouldSendTaskFailure("account_deletion", start + 120_000),
    true,
  );
  assert.equal(
    shouldSendTaskFailure("push_enqueue", start + 30 * 60_000 - 1),
    false,
  );
  assert.equal(
    shouldSendTaskFailure("push_enqueue", start + 30 * 60_000),
    true,
  );
  resetScheduledReportThrottleForTests();
});

test("the cron monitor config matches the cron trigger of the Worker", async () => {
  const { readFile } = await import("node:fs/promises");
  const wrangler = await readFile(
    new URL("../wrangler.jsonc", import.meta.url),
    "utf8",
  );
  assert.match(
    wrangler,
    new RegExp(
      `"crons":\\s*\\[\\s*"${scheduledMonitorConfig.schedule.value.replaceAll("*", "\\*")}"\\s*\\]`,
    ),
  );
});
