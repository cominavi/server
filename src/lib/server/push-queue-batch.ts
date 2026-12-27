import { diagnosticLog } from "./diagnostic-log";
import * as Sentry from "@sentry/cloudflare";

import { describeError } from "./error-description";

const sentryRepeatSeconds = 5 * 60;
let lastSentToSentryAt = Number.NEGATIVE_INFINITY;

/**
 * Runs every message of one queue batch to its end.
 *
 * The messages are independent. With `Promise.all`, the first message that
 * threw rejected the handler while the others still had requests to APNs in
 * flight, and Cloudflare then delivered the whole batch again, including the
 * messages that had not failed. Here a message that throws is retried alone
 * and the others finish and acknowledge themselves.
 *
 * This function does not reject, so the batch is never retried as a whole.
 * `message.retry()` does not count as a failed invocation; the consumer's
 * `max_retries` and dead-letter queue still apply to the message.
 */
export async function processPushQueueBatch<Body>(
  messages: readonly Message<Body>[],
  process: (message: Message<Body>) => Promise<void>,
  nowMilliseconds: () => number = Date.now,
): Promise<void> {
  // The async wrapper turns a synchronous throw into a rejection.
  const results = await Promise.allSettled(
    messages.map(async (message) => process(message)),
  );
  let firstError: unknown;
  let failures = 0;
  results.forEach((result, index) => {
    if (result.status !== "rejected") return;
    const message = messages[index]!;
    const error = result.reason as unknown;
    failures += 1;
    firstError ??= error;
    // The body is not logged: the IDs in it add nothing to the message ID,
    // and a later kind of body could contain more.
    console.error({
      event: "push_queue_message_failed",
      messageID: message.id,
      attempts: message.attempts,
      // Not cut: the D1 cause comes after the text of the failed query.
      ...describeError(error),
    });
    try {
      message.retry();
    } catch (retryError) {
      console.error({
        event: "push_queue_retry_failed",
        messageID: message.id,
        errorType:
          retryError instanceof Error ? retryError.name : typeof retryError,
      });
    }
  });
  diagnosticLog("push_batch", {
    // A fulfilled handler can still schedule an APNs retry. Only apns_result
    // describes provider outcomes. This measures incoming attempts and throws.
    outcome: failures ? "handler_error" : "handlers_completed",
    size: messages.length,
    rejected_handlers: failures,
    redelivered_messages: messages.filter((message) => message.attempts > 1)
      .length,
    oldest_ms: messages.reduce(
      (age, message) =>
        Math.max(
          age,
          Date.now() - (message.timestamp?.getTime() ?? Date.now()),
        ),
      0,
    ),
  });
  if (failures === 0) return;

  // The handler no longer throws, so Sentry would not hear of a failure on
  // its own. One event for each 5 minutes and isolate; the log has them all.
  // Without a Sentry client the call does nothing.
  const nowSeconds = nowMilliseconds() / 1000;
  if (nowSeconds - lastSentToSentryAt < sentryRepeatSeconds) return;
  lastSentToSentryAt = nowSeconds;
  Sentry.withScope((scope) => {
    scope.setTag("queue", "cominavi-push");
    scope.setExtra("failedMessages", failures);
    scope.setExtra("batchSize", messages.length);
    Sentry.captureException(firstError);
  });
}
