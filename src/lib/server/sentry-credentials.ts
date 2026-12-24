// Sign-in routes. Their bodies and query strings contain live credentials:
// refresh tokens, provider identity tokens, authorization and completion codes,
// PKCE verifiers, entry grants and invite codes.
const credentialRoutePattern =
  /^\/(?:api\/v2\/(?:auth|me\/identities)|auth|oauth)(?:\/|$)/i;

const credentialHeaderPattern = /^(?:authorization|cookie)$/i;
const credentialHeaderAttributePattern =
  /^http\.request\.header\.(?:authorization|cookie)(?:\.|$)/i;

interface SpanFields {
  description?: string;
  data?: Record<string, unknown>;
}

interface EventFields {
  transaction?: string;
  request?: {
    url?: string;
    data?: unknown;
    cookies?: unknown;
    query_string?: unknown;
    headers?: Record<string, string>;
  };
  contexts?: { trace?: SpanFields };
}

/** Accepts a URL, a path, or a transaction name such as `POST /api/v2/me`. */
export function isCredentialRoute(target: unknown): boolean {
  if (typeof target !== "string") return false;
  const url = target.replace(/^[a-z]+ (?=\/|https?:)/i, "");
  try {
    return credentialRoutePattern.test(
      new URL(url, "https://cominavi.invalid").pathname,
    );
  } catch {
    return false;
  }
}

/**
 * Removes credentials from an error or a transaction, in place.
 *
 * The SDK copies the `Authorization` header into `event.request` unfiltered,
 * so that header and cookies go for every route. The body and the query string
 * go for the sign-in routes only.
 */
export function scrubCredentialsFromSentryEvent(event: EventFields): void {
  const { request } = event;
  const trace = event.contexts?.trace;
  // Hono can name the transaction after a wildcard (`POST /api/v2/*`), so the
  // URL decides first.
  const isCredentialEvent = [
    request?.url,
    event.transaction,
    trace?.data?.["url.path"],
  ].some(isCredentialRoute);

  if (request) {
    delete request.cookies;
    for (const header of Object.keys(request.headers ?? {})) {
      if (credentialHeaderPattern.test(header)) delete request.headers![header];
    }
    if (isCredentialEvent) {
      delete request.data;
      delete request.query_string;
      if (request.url) request.url = withoutQuery(request.url);
    }
  }
  if (trace) scrubCredentialsFromSentrySpan(trace);
}

/** Removes credentials from the attributes of one span, in place. */
export function scrubCredentialsFromSentrySpan(span: SpanFields): void {
  const { data } = span;
  if (!data) return;
  const isCredentialSpan = [
    data["url.path"],
    data["url.full"],
    data["http.url"],
    data["http.target"],
    span.description,
  ].some(isCredentialRoute);

  for (const attribute of Object.keys(data)) {
    if (credentialHeaderAttributePattern.test(attribute)) {
      delete data[attribute];
    }
  }
  if (!isCredentialSpan) return;
  delete data["http.request.body.data"];
  delete data["url.query"];
  delete data["http.query"];
  for (const attribute of ["url.full", "http.url", "http.target"]) {
    const value = data[attribute];
    if (typeof value === "string") data[attribute] = withoutQuery(value);
  }
}

function withoutQuery(url: string): string {
  return url.replace(/[?#].*$/s, "");
}
