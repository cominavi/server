import * as Sentry from "@sentry/cloudflare";

import {
  activeCrawlerSnapshotStillCurrent,
  loadActiveSnapshotVersionRow,
  loadSnapshotObjectBytes,
  parseCrawlerSnapshotEvent,
  type SnapshotVersionRow,
} from "../lib/server/crawler-snapshots";
import {
  loadRealtimeResetRows,
  snapshotEventResponse,
} from "../lib/server/realtime-api";
import {
  decodeSnapshotEventSlice,
  hasRenderedSnapshot,
  openRenderedSnapshot,
  renderedSnapshotCapacity,
  renderSnapshotUpdates,
  snapshotEventSlices,
  storeRenderedSnapshot,
  type RenderedSnapshot,
  type RenderedSnapshotIdentity,
  type StoredRenderedSnapshot,
  type SnapshotUpdateSerializer,
} from "../lib/server/realtime-snapshot-render";
import { describeError } from "../lib/server/error-description";
import { ServiceError } from "../lib/server/service-error";
import {
  loadTagOverlayObjectBytes,
  resolveTagOverlay,
  type TagOverlayObjectRow,
  type TagOverlayStatus,
} from "../lib/server/tag-overlays";
import { serializeRealtimeUpdate } from "./routers/realtime-updates";

/**
 * Serves the complete-snapshot responses of
 * `GET /api/v2/events/{eventNumber}/updates` (a reset for a caller on another
 * publication, and the query-free legacy feed) as a stream: the snapshot part
 * comes from the object rendered once per publication, and only the small
 * append-log part is built per request. The bytes equal what the oRPC handler
 * returns for the same state; that handler stays the fallback.
 */

export const realtimeUpdatesBrowserCacheControl =
  "public, max-age=60, stale-while-revalidate=60, stale-if-error=86400";
export const realtimeUpdatesCDNCacheControl =
  "public, max-age=60, stale-while-revalidate=300, stale-if-error=86400";

const encoder = new TextEncoder();

const serializeSnapshotUpdate: SnapshotUpdateSerializer = (event, cursor) =>
  serializeRealtimeUpdate(snapshotEventResponse(event, cursor));

const failureReportIntervalMilliseconds = 5 * 60 * 1_000;
let lastFailureReportAt = Number.NEGATIVE_INFINITY;

/**
 * Every request on this public route meets the same D1 or R2 incident, so one
 * isolate reports at most one failure in each interval and logs the others.
 */
export function shouldReportRealtimeResetFailure(now = Date.now()): boolean {
  if (now - lastFailureReportAt < failureReportIntervalMilliseconds) {
    return false;
  }
  lastFailureReportAt = now;
  return true;
}

/**
 * Renders the reset feed of an activated publication. It runs after the
 * publication is committed, so running out of memory or CPU here costs the
 * next reader a rebuild and never the publication. It reads the stored
 * snapshot, as that rebuild does, so both write the same bytes.
 */
export async function prerenderRealtimeReset(
  env: Pick<Cloudflare.Env, "COMINAVI_DB" | "COMINAVI_CATALOGS">,
  publication: RenderedSnapshotIdentity,
): Promise<void> {
  const row = await loadActiveSnapshotVersionRow(
    env.COMINAVI_DB,
    publication.eventNumber,
  );
  if (
    row?.revision !== publication.revision ||
    row.publicationCursor !== publication.publicationCursor
  ) {
    return; // A later publication is active and renders itself.
  }
  const bucket = env.COMINAVI_CATALOGS;
  const identity: RenderedSnapshotIdentity = {
    eventNumber: publication.eventNumber,
    revision: row.revision,
    publicationCursor: row.publicationCursor,
    sourceKey: row.objectKey,
  };
  await ensureRenderedSnapshot(bucket, row, identity);
}

/**
 * One render keeps the snapshot and the rendered bytes in memory, about 35 MB
 * at 15 MB of snapshot, and the first readers after a publication arrive
 * together. An isolate therefore renders one snapshot at a time. Other
 * requests poll with their own timers and never await a promise of the
 * rendering request, which the runtime can end without settling it. For the
 * same reason the slot expires.
 */
const renderSlotMilliseconds = 8_000;
/** Longer than a slot, so that a waiter can still take over a lost render. */
const renderWaitMilliseconds = 16_000;
const renderSlotPollMilliseconds = 100;
let renderSlotOwner: symbol | null = null;
let renderSlotExpiresAt = 0;

const renderSlotIsTaken = () =>
  renderSlotOwner !== null && Date.now() < renderSlotExpiresAt;

/**
 * Returns null when the rendered object is stored, by this request or another.
 * R2 refuses writes to one key that come too fast, for example from several
 * isolates that render the same publication. Then the result is the render of
 * this request, so that the work is not lost.
 */
async function ensureRenderedSnapshot(
  bucket: R2Bucket,
  row: SnapshotVersionRow,
  identity: RenderedSnapshotIdentity,
): Promise<RenderedSnapshot | null> {
  const giveUpAt = Date.now() + renderWaitMilliseconds;
  for (;;) {
    while (renderSlotIsTaken()) {
      if (Date.now() >= giveUpAt) {
        throw new ServiceError(
          "crawler_snapshot_unavailable",
          503,
          "The realtime snapshot is still being prepared.",
        );
      }
      await new Promise((resolve) =>
        setTimeout(resolve, renderSlotPollMilliseconds),
      );
    }
    if (await hasRenderedSnapshot(bucket, identity, row.updateCount))
      return null;
    // Another request can take the slot during the check.
    if (!renderSlotIsTaken()) break;
  }
  const owner = Symbol("render");
  renderSlotOwner = owner;
  renderSlotExpiresAt = Date.now() + renderSlotMilliseconds;
  try {
    const rendered = await renderStoredSnapshot(bucket, row, identity);
    try {
      await storeRenderedSnapshot(bucket, identity, rendered);
      return null;
    } catch (error) {
      console.error({
        event: "realtime_reset_store_failed",
        ...describeError(error),
      });
      // Another isolate usually won the write; then its object is the source.
      const stored = await hasRenderedSnapshot(
        bucket,
        identity,
        row.updateCount,
      ).catch(() => false);
      if (stored) return null;
      // Nothing else shows that each cache miss renders the snapshot again.
      if (shouldReportRealtimeResetFailure()) Sentry.captureException(error);
      return rendered;
    }
  } finally {
    if (renderSlotOwner === owner) renderSlotOwner = null;
  }
}

/**
 * Returns null when the request is not a complete-snapshot response or needs
 * the general handler: no active snapshot, an incremental page, or append-log
 * state rows that sort between snapshot events.
 */
export async function serveRealtimeReset(
  request: Request,
  env: Pick<Cloudflare.Env, "COMINAVI_DB" | "COMINAVI_CATALOGS">,
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<Response | null> {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const url = new URL(request.url);
  const eventNumber = Number(url.pathname.split("/")[4]);
  const callerRevision = url.searchParams.get("publicationRevision");
  const tagRevision = url.searchParams.get("tagRevision");
  const database = env.COMINAVI_DB;
  const bucket = env.COMINAVI_CATALOGS;

  let rebuilt = false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const row = await loadActiveSnapshotVersionRow(database, eventNumber);
    if (!row) return null;
    const legacyRequest = callerRevision === null;
    const resetRequired = !legacyRequest && callerRevision !== row.revision;
    if (!legacyRequest && !resetRequired) return null;

    const [rows, overlay] = await Promise.all([
      loadRealtimeResetRows(database, eventNumber, row.publicationCursor),
      tagRevision === null
        ? undefined
        : resolveTagOverlay(database, eventNumber, tagRevision),
    ]);
    const identity: RenderedSnapshotIdentity = {
      eventNumber,
      revision: row.revision,
      publicationCursor: row.publicationCursor,
      sourceKey: row.objectKey,
    };
    let stored: StoredRenderedSnapshot | RenderedSnapshot | null =
      await openRenderedSnapshot(bucket, identity, row.updateCount);
    if (!stored) {
      // One request parses the snapshot at most once on this path.
      if (rebuilt) return null;
      rebuilt = true;
      const render = ensureRenderedSnapshot(bucket, row, identity);
      // The render outlives a client that leaves, because others wait for it.
      waitUntil(render.catch(() => undefined));
      stored =
        (await render) ??
        (await openRenderedSnapshot(bucket, identity, row.updateCount));
      if (!stored) return null;
    }
    const snapshot = stored;
    let bodyStreamed = false;
    try {
      if (
        !(await activeCrawlerSnapshotStillCurrent(database, eventNumber, row))
      ) {
        continue;
      }

      // Updates that share the publication cursor ascend by event key. State
      // rows come from the append log; their keys normally sort entirely after
      // or before the snapshot's, so they join the rendered run at one end.
      const stateRows = rows.baselineStateRows;
      let before: typeof stateRows = [];
      let after: typeof stateRows = [];
      if (snapshot.updateCount === 0 || stateRows.length === 0) {
        after = stateRows;
      } else if (stateRows[0]!.eventKey > snapshot.lastEventKey) {
        after = stateRows;
      } else if (
        stateRows[stateRows.length - 1]!.eventKey < snapshot.firstEventKey
      ) {
        before = stateRows;
      } else {
        return null;
      }
      const beforeJSON = before.map(serializeRealtimeUpdate).join(",");
      const afterJSON = [...after, ...rows.deltaRows]
        .map(serializeRealtimeUpdate)
        .join(",");

      const head =
        `{"eventNumber":${eventNumber},"hasMore":false,` +
        `"publicationRevision":"${row.revision}",` +
        `"publicationGeneration":${row.generation},` +
        `"publicationCursor":${row.publicationCursor},` +
        `"resetRequired":${resetRequired},"updates":[`;
      let tagStatus: TagOverlayStatus | undefined = overlay?.status;
      const overlayObject: TagOverlayObjectRow | undefined =
        overlay?.status === "current" ? overlay.object : undefined;

      const headers = new Headers({
        "Content-Type": "application/json",
        "X-Content-Type-Options": "nosniff",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers":
          "Cache-Control, CDN-Cache-Control, ETag",
      });
      const cacheable = () => {
        headers.set("Cache-Control", realtimeUpdatesBrowserCacheControl);
        headers.set("CDN-Cache-Control", realtimeUpdatesCDNCacheControl);
        headers.set(
          "Cloudflare-CDN-Cache-Control",
          realtimeUpdatesCDNCacheControl,
        );
      };
      const uncacheable = () => {
        headers.set("Cache-Control", "private, no-store");
        headers.set("CDN-Cache-Control", "no-store");
        headers.set("Cloudflare-CDN-Cache-Control", "no-store");
        headers.delete("ETag");
      };

      let overlayBytes: Uint8Array | null = null;
      if (tagStatus === "invalidated") {
        uncacheable();
      } else {
        // The ETag covers every byte through content digests, so a matching
        // conditional request is answered without transferring either R2 body.
        const etag = await resetETag([
          head,
          await sha256Hex(beforeJSON),
          snapshot.sha256,
          await sha256Hex(afterJSON),
          tagStatus ?? "",
          overlayObject?.objectSHA256 ?? "",
        ]);
        cacheable();
        headers.set("ETag", etag);
        if (ifNoneMatchMatches(request.headers.get("If-None-Match"), etag)) {
          return new Response(null, { status: 304, headers });
        }
        if (overlayObject) {
          overlayBytes = await loadTagOverlayObjectBytes(
            bucket,
            eventNumber,
            overlayObject,
          );
          if (!overlayBytes) {
            tagStatus = "unavailable";
            uncacheable();
          }
        }
      }

      const tail =
        "]" +
        (tagStatus === undefined ? "" : `,"tagOverlayStatus":"${tagStatus}"`) +
        (overlayBytes ? `,"tagOverlay":` : "");
      const parts: Array<Uint8Array | ReadableStream<Uint8Array>> = [
        encoder.encode(
          head +
            beforeJSON +
            (beforeJSON && snapshot.updateCount > 0 ? "," : ""),
        ),
      ];
      if (snapshot.updateCount > 0) {
        parts.push("bytes" in snapshot ? snapshot.bytes : snapshot.body);
      }
      parts.push(
        encoder.encode(
          (afterJSON && (beforeJSON || snapshot.updateCount > 0) ? "," : "") +
            afterJSON +
            tail,
        ),
      );
      if (overlayBytes) parts.push(overlayBytes);
      parts.push(encoder.encode("}"));
      if (request.method === "HEAD") {
        return new Response(null, { status: 200, headers });
      }
      const byteCount = parts.reduce(
        (total, part) =>
          total +
          (part instanceof Uint8Array ? part.byteLength : snapshot.byteCount),
        0,
      );
      const body = concatenate(parts, byteCount, waitUntil);
      bodyStreamed = snapshot.updateCount > 0;
      return new Response(body, { status: 200, headers });
    } finally {
      // R2 keeps an unread body open until the request ends.
      if (!bodyStreamed && "body" in snapshot) {
        await snapshot.body.cancel().catch(() => undefined);
      }
    }
  }
  return null;
}

/** Rebuilds a missing rendered feed from the immutable snapshot object. */
async function renderStoredSnapshot(
  bucket: R2Bucket,
  row: SnapshotVersionRow,
  identity: RenderedSnapshotIdentity,
): Promise<RenderedSnapshot> {
  const bytes = await loadSnapshotObjectBytes(bucket, row);
  return renderCanonicalSnapshot(
    bytes,
    identity.publicationCursor,
    row.updateCount,
  );
}

export async function renderCanonicalSnapshot(
  bytes: Uint8Array,
  publicationCursor: number,
  updateCount: number,
): Promise<RenderedSnapshot> {
  const rendered = await renderSnapshotUpdates(
    (function* () {
      for (const slice of snapshotEventSlices(bytes)) {
        yield parseCrawlerSnapshotEvent(decodeSnapshotEventSlice(slice));
      }
    })(),
    publicationCursor,
    serializeSnapshotUpdate,
    renderedSnapshotCapacity({ byteCount: bytes.byteLength, updateCount }),
  );
  if (rendered.updateCount !== updateCount) {
    throw new ServiceError(
      "crawler_snapshot_unavailable",
      503,
      "The active snapshot metadata is inconsistent.",
    );
  }
  return rendered;
}

/**
 * One body from byte arrays and streams, in order. The total is known before
 * the first byte, so the response has a Content-Length and a body that ends
 * early is an error for the cache and the client instead of shorter JSON.
 */
function concatenate(
  parts: Array<Uint8Array | ReadableStream<Uint8Array>>,
  byteCount: number,
  waitUntil: (promise: Promise<unknown>) => void,
): ReadableStream<Uint8Array> {
  // workerd pipes its own fixed-length stream without running JavaScript for
  // each chunk; other runtimes (the Node test suite) use the standard one.
  const FixedLength = (
    globalThis as {
      FixedLengthStream?: new (
        length: number,
      ) => TransformStream<Uint8Array, Uint8Array>;
    }
  ).FixedLengthStream;
  const { readable, writable } = FixedLength
    ? new FixedLength(byteCount)
    : new TransformStream<Uint8Array, Uint8Array>();
  waitUntil(
    (async () => {
      try {
        for (const part of parts) {
          if (part instanceof Uint8Array) {
            const writer = writable.getWriter();
            try {
              await writer.write(part);
            } finally {
              writer.releaseLock();
            }
          } else {
            await part.pipeTo(writable, { preventClose: true });
          }
        }
        await writable.close();
      } catch (error) {
        // The reader went away or a source failed. Release what is left.
        await writable.abort(error).catch(() => undefined);
        for (const part of parts) {
          if (!(part instanceof Uint8Array) && !part.locked) {
            await part.cancel(error).catch(() => undefined);
          }
        }
      }
    })(),
  );
  return readable;
}

async function resetETag(components: string[]): Promise<string> {
  return `"reset1-${await sha256Hex(JSON.stringify(components))}"`;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function ifNoneMatchMatches(
  value: string | null,
  etag: string,
): boolean {
  const expected = etag.startsWith("W/") ? etag.slice(2) : etag;
  return (
    value?.split(",").some((candidate) => {
      const trimmed = candidate.trim();
      return (
        trimmed === "*" ||
        (trimmed.startsWith("W/") ? trimmed.slice(2) : trimmed) === expected
      );
    }) ?? false
  );
}
