import { createHash } from "node:crypto";
import { z } from "zod";
import { authenticateCrawlerRequest } from "../lib/server/crawler-ingest";
import {
  enqueueSnapshotPrewriteCleanup,
  fenceStreamedSnapshot,
  maximumCrawlerSnapshotPublicationBytes,
  publishParsedCrawlerSnapshot,
  type StreamedPublication,
} from "../lib/server/crawler-snapshots";
import {
  renderedSnapshotMetadata,
  streamedSnapshotPrefix,
  type RenderedSnapshotMetadata,
} from "../lib/server/realtime-snapshot-render";
import { ServiceError } from "../lib/server/service-error";
import { snapshotSchema } from "./routers/crawler-snapshots";

export const maximumStreamedEvents = 40_000;
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const eventKey = z.string().regex(/^[A-Za-z0-9._:-]{8,240}$/);
const manifestSchema = z.strictObject({
  baseRevision: z.union([digest, z.literal("none")]),
  snapshot: snapshotSchema.omit({ events: true }).strict(),
  publicationCursor: z.int().nonnegative(),
  source: z.strictObject({
    key: z.string(),
    sha256: digest,
    byteCount: z.int().positive().max(maximumCrawlerSnapshotPublicationBytes),
  }),
  rendered: z.strictObject({
    key: z.string(),
    sha256: digest,
    byteCount: z
      .int()
      .positive()
      .max(48 * 1024 * 1024),
    updateCount: z.int().positive().max(maximumStreamedEvents),
    firstEventKey: eventKey,
    lastEventKey: eventKey,
  }),
});

// One immutable pair per exact rendering, separate from the rebuildable cache.
export function streamedObjectKeys(
  snapshot: StreamedPublication["snapshot"],
  cursor: number,
  source: { sha256: string; byteCount: number },
  rendered: RenderedSnapshotMetadata,
) {
  const hash = createHash("sha256")
    .update(
      JSON.stringify([
        cursor,
        source.sha256,
        source.byteCount,
        rendered.sha256,
        rendered.byteCount,
        rendered.updateCount,
        rendered.firstEventKey,
        rendered.lastEventKey,
      ]),
    )
    .digest("hex");
  const key = `${streamedSnapshotPrefix}${snapshot.eventNumber}/${snapshot.revision}/${hash}.json.gz`;
  return { source: key, rendered: key + ".updates" };
}

export function parseStreamedManifest(value: unknown): StreamedPublication {
  const parsed = manifestSchema.safeParse(value);
  if (parsed.success) {
    const { snapshot, source, rendered, publicationCursor } = parsed.data;
    const keys = streamedObjectKeys(
      snapshot,
      publicationCursor,
      source,
      rendered,
    );
    if (
      source.key === keys.source &&
      rendered.key === keys.rendered &&
      (rendered.updateCount === 1
        ? rendered.firstEventKey === rendered.lastEventKey
        : rendered.firstEventKey < rendered.lastEventKey)
    )
      return parsed.data;
  }
  throw new ServiceError(
    "invalid_crawler_snapshot",
    400,
    "Invalid publication manifest.",
  );
}

function verify(
  object: R2Object | null,
  expected: StreamedPublication["source"],
  metadata: Record<string, string>,
) {
  if (
    !object ||
    object.size !== expected.byteCount ||
    !object.checksums.sha256 ||
    Buffer.from(object.checksums.sha256).toString("hex") !== expected.sha256 ||
    Object.entries(metadata).some(
      ([name, value]) => object.customMetadata?.[name] !== value,
    )
  ) {
    throw new ServiceError(
      "crawler_snapshot_unavailable",
      503,
      "Snapshot object verification failed.",
    );
  }
}

export async function handleStreamedSnapshot(
  request: Request,
  env: Pick<
    Cloudflare.Env,
    "COMINAVI_CRAWLER_SNAPSHOT_SECRET" | "COMINAVI_DB" | "COMINAVI_CATALOGS"
  >,
  role: "source" | "rendered" | "activate",
) {
  // Sign the same small manifest on every step. The signed idempotency
  // key selects the operation. R2 authenticates the body against its digest.
  const limit = 4096;
  const headers = new Headers(request.headers);
  headers.delete("Content-Length");
  const manifest = request.headers.get("X-ComiNavi-Snapshot") ?? "";
  if (manifest.length > limit)
    throw new ServiceError(
      "invalid_crawler_snapshot",
      413,
      "Manifest too large.",
    );
  const signed = await authenticateCrawlerRequest(
    role === "activate"
      ? request
      : new Request(request.url, { method: "POST", headers, body: manifest }),
    env.COMINAVI_CRAWLER_SNAPSHOT_SECRET,
    Date.now(),
    limit,
  );
  let value: unknown;
  try {
    value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(signed.rawBody),
    );
  } catch {
    throw new ServiceError(
      "invalid_crawler_snapshot",
      400,
      "Invalid publication manifest.",
    );
  }
  const publication = parseStreamedManifest(value);
  const { snapshot, source, rendered, publicationCursor } = publication;
  const { eventNumber, revision } = snapshot;
  if (
    signed.idempotencyKey !==
    `crawler-stream:${role}:${eventNumber}:${revision}`
  )
    throw new ServiceError(
      "invalid_crawler_signature",
      401,
      "Crawler request authentication failed.",
    );

  const bucket = env.COMINAVI_CATALOGS;
  const options = renderedSnapshotMetadata(
    { eventNumber, revision, publicationCursor },
    rendered,
  );
  const responseHeaders = {
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (role === "activate") {
    const activationID = await fenceStreamedSnapshot(
      env.COMINAVI_DB,
      source.key,
    );
    const [original, feed] = await Promise.all([
      bucket.head(source.key),
      bucket.head(rendered.key),
    ]);
    verify(original, source, {});
    verify(feed, rendered, options.customMetadata);
    const result = await publishParsedCrawlerSnapshot(
      env.COMINAVI_DB,
      bucket,
      { ...signed, byteCount: source.byteCount },
      { ...publication, activationID },
    );
    return Response.json(result, {
      status: result.duplicate ? 200 : 202,
      headers: responseHeaders,
    });
  }
  const part = publication[role];
  if (
    !request.body ||
    request.headers.get("Content-Length") !== String(part.byteCount) ||
    request.headers.has("Content-Encoding")
  )
    throw new ServiceError(
      "invalid_crawler_snapshot",
      400,
      "Invalid upload length or encoding.",
    );
  await enqueueSnapshotPrewriteCleanup(
    env.COMINAVI_DB,
    {
      eventNumber,
      revision,
      objectKey: source.key,
      objectSHA256: source.sha256,
    },
    Date.now(),
  );
  const stored = await bucket
    .put(part.key, request.body, {
      ...(role === "rendered"
        ? options
        : { httpMetadata: { contentType: "application/gzip" } }),
      onlyIf: { etagDoesNotMatch: "*" },
      sha256: part.sha256,
    })
    .catch(() => {
      throw new ServiceError(
        "crawler_snapshot_unavailable",
        503,
        "Snapshot upload failed.",
      );
    });
  verify(
    stored ?? (await bucket.head(part.key)),
    part,
    role === "rendered" ? options.customMetadata : {},
  );
  return Response.json(
    { role, sha256: part.sha256, byteCount: part.byteCount },
    { headers: responseHeaders },
  );
}
