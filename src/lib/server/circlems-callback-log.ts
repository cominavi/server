import { CirclemsTokenError } from "./circlems-oauth";
import { AuthenticationError } from "./cominavi-auth";
import { ServiceError } from "./service-error";

/**
 * Writes one line for a failed Circle.ms callback; the app shows only "failed".
 * The error message stays out of the log: it can quote a statement with its
 * parameters.
 */
export function logCirclemsCallbackFailure(error: unknown): void {
  const known =
    error instanceof ServiceError ||
    error instanceof AuthenticationError ||
    error instanceof CirclemsTokenError;
  console.warn({
    event: "circlems_callback_failed",
    code: known ? error.code : null,
    status: error instanceof CirclemsTokenError ? error.status : null,
    errorType: error instanceof Error ? error.name : typeof error,
  });
}
