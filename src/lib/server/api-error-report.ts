import { ORPCError } from "@orpc/server";
import * as Sentry from "@sentry/cloudflare";

/**
 * Reports an error that an API procedure did not expect.
 *
 * Expected failures reach the client as typed 4xx errors and are not defects.
 * A typed 5xx is a dependency that the code already handles; it gets a log
 * line so that its rate is visible. Anything else is a defect and becomes a
 * Sentry issue. The response that the client receives does not change.
 */
export function reportUnhandledAPIError(error: unknown): void {
  try {
    if (error instanceof ORPCError) {
      if (error.status < 500) return;
      console.warn({
        event: "api_upstream_error",
        status: error.status,
        code: error.code,
      });
      return;
    }
    // The message stays out of the log: on a sync route it can quote plan
    // content. Sentry receives it through the scrubbers in api/app.ts.
    console.error({
      event: "api_unhandled_error",
      errorType: error instanceof Error ? error.name : typeof error,
    });
    Sentry.captureException(error, {
      mechanism: { handled: false, type: "cominavi.api_procedure" },
    });
  } catch {
    // Telemetry must not change the response.
  }
}
