// Sign-in routes. Their bodies and query strings contain live credentials:
// refresh tokens, provider identity tokens, authorization and completion codes,
// PKCE verifiers, entry grants and invite codes.
const credentialRoutePattern =
  /^\/(?:api\/v2\/(?:auth|me\/identities)|auth|oauth)(?:\/|$)/i;

// Routes with a live Shared Plan invitation token as a path segment. One slash
// before the group: `\/+` there is quadratic on a long run of slashes, and
// anybody can send one.
const pathTokenPattern = /(\/(?:join|api\/+v2\/+invitations)\/+)[^/]+/gi;

const urlAttributes = [
  "url.path",
  "url.full",
  "url",
  "http.url",
  "http.target",
];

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

/**
 * Accepts a URL, a path, or a transaction name such as `POST /api/v2/me`.
 *
 * Astro decodes a path and collapses repeated slashes before it picks a page,
 * so `//auth/google` and `/%61uth/google` are sign-in routes too.
 */
export function isCredentialRoute(target: unknown): boolean {
  if (typeof target !== "string") return false;
  const path = withoutQuery(target)
    .replace(/^[a-z]+ (?=\/|https?:)/i, "")
    .replace(/^https?:\/\/[^/]*/i, "");
  return credentialRoutePattern.test(
    decodeRepeatedly(path).replace(/\/{2,}/g, "/"),
  );
}

/** Astro decodes a path until it is stable, at most this often. */
const maximumDecodes = 11;

function decodeRepeatedly(value: string): string {
  let decoded = value;
  try {
    for (let round = 0; round < maximumDecodes; round += 1) {
      const next = decodeURI(decoded);
      if (next === decoded) break;
      decoded = next;
    }
  } catch {
    // A malformed escape stays as it is.
  }
  return decoded;
}

/** Replaces an invitation token in a URL, a path or a transaction name. */
function withoutPathToken(value: string): string {
  // Only the path is decoded: a malformed query must not stop the match.
  const path = value.split(/[?#]/, 1)[0]!;
  const decoded = decodeRepeatedly(path);
  const redacted = decoded.replace(pathTokenPattern, "$1[token]");
  return redacted === decoded ? value : redacted + value.slice(path.length);
}

/**
 * Removes credentials from an error or a transaction, in place.
 *
 * The SDK copies the `Authorization` header into `event.request` unfiltered,
 * so that header and cookies go for every route. The body, the query string and
 * the referrer go for the sign-in routes only.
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

  if (event.transaction) {
    event.transaction = withoutPathToken(event.transaction);
  }
  if (request) {
    if (request.url) request.url = withoutPathToken(request.url);
    delete request.cookies;
    for (const header of Object.keys(request.headers ?? {})) {
      if (
        credentialHeaderPattern.test(header) ||
        (isCredentialEvent && /^referer$/i.test(header))
      ) {
        delete request.headers![header];
      } else if (/^referer$/i.test(header)) {
        // The invitation page sends `no-referrer`; this covers other clients.
        request.headers![header] = withoutPathToken(request.headers![header]!);
      }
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
  if (span.description) span.description = withoutPathToken(span.description);
  const { data } = span;
  if (!data) return;
  const isCredentialSpan = [
    ...urlAttributes.map((attribute) => data[attribute]),
    span.description,
  ].some(isCredentialRoute);
  for (const attribute of [...urlAttributes, "http.request.header.referer"]) {
    const value = data[attribute];
    if (typeof value === "string") data[attribute] = withoutPathToken(value);
  }

  for (const attribute of Object.keys(data)) {
    if (credentialHeaderAttributePattern.test(attribute)) {
      delete data[attribute];
    }
  }
  if (!isCredentialSpan) return;
  delete data["http.request.body.data"];
  delete data["url.query"];
  delete data["http.query"];
  delete data["http.request.header.referer"];
  for (const attribute of urlAttributes) {
    const value = data[attribute];
    if (typeof value === "string") data[attribute] = withoutQuery(value);
  }
}

function withoutQuery(url: string): string {
  return url.replace(/[?#].*$/s, "");
}
