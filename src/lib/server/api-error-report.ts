import { ORPCError, ValidationError } from "@orpc/server";
import * as Sentry from "@sentry/cloudflare";

/**
 * Reports an error that an API procedure did not expect.
 *
 * It runs around the procedure call only (oRPC `clientInterceptors`), so a
 * request that oRPC rejects before the call, such as a malformed body, is not
 * reported: a caller without authentication must not be able to create error
 * events.
 *
 * Expected failures reach the client as typed 4xx errors and are not defects.
 * A typed 5xx is a dependency that the code already handles; it gets a log
 * line so that its rate is visible. A response that fails its own output
 * schema, and any other error, is a defect and becomes a Sentry issue. The
 * response that the client receives does not change.
 */
export function reportUnhandledAPIError(
  error: unknown,
  call?: { path?: readonly string[] },
): void {
  try {
    const procedure = call?.path?.join(".") ?? null;
    const brokenContract =
      error instanceof ORPCError &&
      error.status >= 500 &&
      error.cause instanceof ValidationError;
    if (error instanceof ORPCError && !brokenContract) {
      if (error.status < 500) return;
      console.warn({
        event: "api_upstream_error",
        procedure,
        status: error.status,
        code: error.code,
      });
      return;
    }
    // The message stays out of the log: it can quote request content.
    console.error({
      event: brokenContract ? "api_output_invalid" : "api_unhandled_error",
      procedure,
      errorType: error instanceof Error ? error.name : typeof error,
    });
    Sentry.withScope((scope) => {
      if (procedure) scope.setTag("api_procedure", procedure);
      Sentry.captureException(error, {
        mechanism: { handled: false, type: "cominavi.api_procedure" },
      });
    });
  } catch {
    // Telemetry must not change the response.
  }
}
