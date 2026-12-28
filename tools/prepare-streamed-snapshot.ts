import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { renderCanonicalSnapshot } from "../src/api/realtime-reset";
import { assertPublicationInput } from "../src/api/routers/crawler-snapshots";
import {
  maximumStreamedEvents,
  parseStreamedManifest,
  streamedObjectKeys,
} from "../src/api/streamed-snapshot";
import {
  assertSnapshotCatalogTargets,
  canonicalCrawlerSnapshotBytes,
  parseCrawlerSnapshotPublication,
} from "../src/lib/server/crawler-snapshots";
/** Run on the publisher with the exact catalog selected by signed authority. */
export async function prepareStreamedSnapshot(
  body: Uint8Array,
  publicationCursor: number,
  catalog: { sha256: string; eventNumber: number; wcIDs: ReadonlySet<number> },
) {
  const { baseRevision, snapshot } = await parseCrawlerSnapshotPublication(
    body,
    (value) => assertPublicationInput(value, maximumStreamedEvents),
    maximumStreamedEvents,
  );
  if (
    snapshot.eventNumber !== catalog.eventNumber ||
    snapshot.catalogPayloadSHA256 !== catalog.sha256
  ) {
    throw new Error("Snapshot catalog mismatch.");
  }
  await assertSnapshotCatalogTargets(catalog.wcIDs, snapshot);
  const canonical = canonicalCrawlerSnapshotBytes(snapshot, body.byteLength);
  const source = gzipSync(canonical);
  const original = {
    sha256: createHash("sha256").update(source).digest("hex"),
    byteCount: source.byteLength,
  };
  const { events, ...header } = snapshot;
  const { bytes: rendered, ...metadata } = await renderCanonicalSnapshot(
    canonical,
    publicationCursor,
    events.length,
  );
  const keys = streamedObjectKeys(
    header,
    publicationCursor,
    original,
    metadata,
  );
  const manifest = parseStreamedManifest({
    baseRevision,
    snapshot: header,
    publicationCursor,
    source: { key: keys.source, ...original },
    rendered: { key: keys.rendered, ...metadata },
  });
  return { manifest, source, rendered };
}
