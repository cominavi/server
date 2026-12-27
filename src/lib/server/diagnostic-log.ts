import * as Sentry from "@sentry/cloudflare";

export function diagnosticLog(
  event:
    | "scheduled_run"
    | "scheduled_task"
    | "apns_result"
    | "push_batch"
    | "following_import_failure"
    | "publication"
    | "following_import_result",
  attributes: Record<string, string | boolean | number>,
) {
  try {
    Sentry.logger.info(event, attributes);
  } catch {
    // Losing a diagnostic must never retry a push or a committed write.
  }
}
