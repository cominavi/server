import { diagnosticLog } from "./diagnostic-log";
import * as Sentry from "@sentry/cloudflare";
import { describeError } from "./error-description";

/** The Sentry cron monitor that the scheduled handler checks in to. */
export const scheduledMonitorSlug = "server-scheduled";

/**
 * Sent with every check-in, so Sentry creates the monitor when it is missing
 * and keeps it equal to this file. The schedule is `triggers.crons` in
 * wrangler.jsonc.
 */
export const scheduledMonitorConfig = {
  schedule: { type: "crontab", value: "*/2 * * * *" },
  timezone: "UTC",
  checkinMargin: 3,
  maxRuntime: 5,
  failureIssueThreshold: 3,
  recoveryThreshold: 2,
} as const;

// A task that fails on every run would send 720 error events a day. One event
// per task per half hour in each isolate keeps the issue alive and the quota
// intact. The log line and the check-in are written for every run.
const sentryRepeatMilliseconds = 30 * 60_000;
const lastSentToSentry = new Map<string, number>();

export function shouldSendTaskFailure(
  task: string,
  nowMilliseconds: number,
): boolean {
  const last = lastSentToSentry.get(task);
  if (last !== undefined && nowMilliseconds - last < sentryRepeatMilliseconds) {
    return false;
  }
  lastSentToSentry.set(task, nowMilliseconds);
  return true;
}

export function resetScheduledReportThrottleForTests(): void {
  lastSentToSentry.clear();
}

export interface ScheduledRunOutcome {
  cron: string;
  durationMs: number;
  tasks: number;
  completed?: string[];
  failures: Array<{ task: string; error: unknown }>;
}

/**
 * Runs every scheduled task to its end and reports the run once.
 *
 * One failing task must not stop the others: they are independent, and a
 * promise that rejects early would let the runtime end the invocation while
 * the remaining tasks still have work in flight. The run still rejects after
 * the report, so Cloudflare records the invocation as failed.
 */
export async function runScheduledTasks(
  cron: string,
  tasks: Readonly<Record<string, () => Promise<unknown>>>,
  report: (outcome: ScheduledRunOutcome) => void = reportScheduledRun,
  now: () => number = Date.now,
): Promise<void> {
  const startedAt = now();
  const names = Object.keys(tasks);
  // The async wrapper turns a synchronous throw into a rejection.
  const results = await Promise.allSettled(
    names.map(async (name) => tasks[name]!()),
  );
  const failures = results.flatMap((result, index) =>
    result.status === "rejected"
      ? [{ task: names[index]!, error: result.reason as unknown }]
      : [],
  );
  try {
    report({
      cron,
      durationMs: now() - startedAt,
      tasks: names.length,
      completed: names.filter(
        (_, index) => results[index]?.status === "fulfilled",
      ),
      failures,
    });
  } catch {
    // Telemetry must not change the outcome of the run.
  }
  if (failures.length > 0) {
    throw new AggregateError(
      failures.map((failure) => failure.error),
      `Scheduled tasks failed: ${failures.map((failure) => failure.task).join(", ")}`,
    );
  }
}

/**
 * One structured line for Workers Logs, one Sentry issue per failed task, and
 * one check-in for the Sentry cron monitor. Outside the Sentry scheduled
 * wrapper (tests, local runs) the Sentry calls have no client and do nothing.
 */
export function reportScheduledRun(
  outcome: ScheduledRunOutcome,
  nowMilliseconds = Date.now(),
): void {
  const failed = outcome.failures.map((failure) => failure.task);
  console.log({
    event: "scheduled_run",
    cron: outcome.cron,
    ok: failed.length === 0,
    tasks: outcome.tasks,
    failed,
    durationMs: outcome.durationMs,
  });
  diagnosticLog("scheduled_run", {
    outcome: failed.length === 0 ? "success" : "failed",
    completed: outcome.completed?.join(",") ?? "",
    failed: failed.join(","),
    duration_ms: outcome.durationMs,
    ok: !failed.length,
  });
  for (const task of [...(outcome.completed ?? []), ...failed]) {
    diagnosticLog("scheduled_task", {
      task,
      outcome: failed.includes(task) ? "failed" : "success",
    });
  }
  for (const failure of outcome.failures) {
    console.error({
      event: "scheduled_task_failed",
      task: failure.task,
      ...describeError(failure.error),
    });
    if (!shouldSendTaskFailure(failure.task, nowMilliseconds)) continue;
    Sentry.withScope((scope) => {
      scope.setTag("scheduled_task", failure.task);
      Sentry.captureException(failure.error, {
        mechanism: { handled: false, type: "cominavi.scheduled_task" },
      });
    });
  }
  Sentry.captureCheckIn(
    {
      monitorSlug: scheduledMonitorSlug,
      status: failed.length === 0 ? "ok" : "error",
      duration: outcome.durationMs / 1_000,
    },
    scheduledMonitorConfig,
  );
}
