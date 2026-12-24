/**
 * Drizzle writes the bound values of a failed query into the error message
 * (`Failed query: <sql>\nparams: <values>`). The values can be device tokens,
 * names or credentials, so they stay out of logs and out of Sentry.
 */
const boundValues = /\nparams: [\s\S]*$/;

export function withoutBoundValues(message: string): string {
  return message.replace(boundValues, "");
}

/** The type and the message of an error, for one structured log line. */
export function describeError(error: unknown): {
  errorType: string;
  message: string;
} {
  if (!(error instanceof Error)) {
    return { errorType: typeof error, message: "non-error value" };
  }
  const cause =
    error.cause instanceof Error
      ? `; cause: ${withoutBoundValues(error.cause.message)}`
      : "";
  return {
    errorType: error.name,
    message: withoutBoundValues(error.message) + cause,
  };
}

export function scrubBoundValuesFromSentryEvent<
  T extends {
    message?: string;
    exception?: { values?: Array<{ value?: string }> };
  },
>(event: T): T {
  if (typeof event.message === "string") {
    event.message = withoutBoundValues(event.message);
  }
  for (const exception of event.exception?.values ?? []) {
    if (typeof exception.value === "string") {
      exception.value = withoutBoundValues(exception.value);
    }
  }
  return event;
}
