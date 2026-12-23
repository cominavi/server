import * as Sentry from "@sentry/cloudflare";

/** The Sentry cron monitor that the scheduled handler checks in to. */
export const scheduledMonitorSlug = "server-scheduled";

export interface ScheduledRunOutcome {
  cron: string;
  durationMs: number;
  tasks: number;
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
export function reportScheduledRun(outcome: ScheduledRunOutcome): void {
  const failed = outcome.failures.map((failure) => failure.task);
  console.log({
    event: "scheduled_run",
    cron: outcome.cron,
    ok: failed.length === 0,
    tasks: outcome.tasks,
    failed,
    durationMs: outcome.durationMs,
  });
  for (const failure of outcome.failures) {
    console.error({
      event: "scheduled_task_failed",
      task: failure.task,
      errorType:
        failure.error instanceof Error
          ? failure.error.name
          : typeof failure.error,
      message:
        failure.error instanceof Error
          ? failure.error.message
          : String(failure.error),
    });
    Sentry.withScope((scope) => {
      scope.setTag("scheduled_task", failure.task);
      Sentry.captureException(failure.error, {
        mechanism: { handled: false, type: "cominavi.scheduled_task" },
      });
    });
  }
  Sentry.captureCheckIn({
    monitorSlug: scheduledMonitorSlug,
    status: failed.length === 0 ? "ok" : "error",
    duration: outcome.durationMs / 1_000,
  });
}
