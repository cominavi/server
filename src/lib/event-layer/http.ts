/**
 * HTTP layer for `GET /api/v2/event-layers/{comiketNo}` (cominavi/cominavi#77).
 *
 * The event layer is public, rarely changing data, so it is served from the
 * precomputed bytes with a strong ETag and a short public cache lifetime. A
 * client that presents the current ETag in `If-None-Match` gets `304`.
 */
import { apiErrorResponse } from "../server/api-response";
import { ServiceError } from "../server/service-error";
import { eventLayerRegistry, type EventLayerRegistry } from "./registry";

export const eventLayerPathPattern = "/api/v2/event-layers/:comiketNo";

/**
 * Five minutes: a correction reaches every client within one deploy plus five
 * minutes, and a client that revalidates after that pays only a `304`.
 */
export const eventLayerCacheControl = "public, max-age=300";

const comiketNoPattern = /^[1-9]\d{0,3}$/;

export function parseEventLayerComiketNo(value: string | undefined): number {
  if (value === undefined || !comiketNoPattern.test(value)) {
    throw new ServiceError(
      "invalid_comiket_no",
      400,
      "The Comiket number must be a positive integer.",
    );
  }
  return Number(value);
}

export function eventLayerNotFoundError(comiketNo: number): ServiceError {
  return new ServiceError(
    "event_layer_not_found",
    404,
    `No event layer is published for Comiket ${comiketNo}.`,
  );
}

export async function serveEventLayer(
  request: Request,
  comiketNoParameter: string | undefined,
  registry: EventLayerRegistry = eventLayerRegistry,
): Promise<Response> {
  try {
    const comiketNo = parseEventLayerComiketNo(comiketNoParameter);
    const representation = await registry.find(comiketNo);
    if (representation === undefined) {
      throw eventLayerNotFoundError(comiketNo);
    }

    const headers = new Headers({
      ...eventLayerCORSHeaders,
      "Cache-Control": eventLayerCacheControl,
      ETag: representation.etag,
      "X-Content-Type-Options": "nosniff",
    });
    if (
      ifNoneMatchMatches(
        request.headers.get("If-None-Match"),
        representation.etag,
      )
    ) {
      return new Response(null, { status: 304, headers });
    }
    headers.set("Content-Type", "application/json; charset=utf-8");
    headers.set("Content-Length", String(representation.body.byteLength));
    return new Response(
      request.method === "HEAD" ? null : representation.body,
      { status: 200, headers },
    );
  } catch (error) {
    const response = apiErrorResponse(error);
    for (const [name, value] of Object.entries(eventLayerCORSHeaders)) {
      response.headers.set(name, value);
    }
    return response;
  }
}

/**
 * The layer is public, so any origin may read it, including the browser-based
 * preview tool (cominavi/cominavi#76). `If-None-Match` is not a CORS-safelisted
 * header, so a conditional request from a page is preflighted.
 */
const eventLayerCORSHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Expose-Headers": "ETag",
} as const;

export function eventLayerPreflightResponse(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...eventLayerCORSHeaders,
      "Access-Control-Allow-Methods": "GET, HEAD",
      "Access-Control-Allow-Headers": "If-None-Match",
      "Access-Control-Max-Age": "86400",
    },
  });
}

/**
 * Weak comparison (RFC 9110 section 13.1.2). Cloudflare turns a strong ETag
 * into a weak one when it compresses the response, so a client may send back
 * `W/"sha256-..."` for the bytes we served. `*` matches only as the whole
 * field value; an entity tag may itself contain commas and asterisks.
 */
export function ifNoneMatchMatches(
  value: string | null,
  etag: string,
): boolean {
  if (value === null) return false;
  if (value.trim() === "*") return true;
  const opaque = (tag: string) => (tag.startsWith("W/") ? tag.slice(2) : tag);
  const expected = opaque(etag);
  for (const match of value.matchAll(/(?:W\/)?"[^"]*"/g)) {
    if (opaque(match[0]) === expected) return true;
  }
  return false;
}
