import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import type { ShinagakiAnalysisImportOptions } from "../tools/prepare-shinagaki-analysis-import";
import { liveStateQuery } from "../tools/shinagaki-analysis-live";

export const shinagakiImportSchema = [
  "migrations/0001_following_imports.sql",
  "migrations/0002_realtime_service.sql",
  "migrations/0003_accounts_shared_plans.sql",
  "migrations/0004_sanitized_catalog.sql",
  "migrations/0005_shared_plan_crdt_notifications.sql",
  "migrations/0006_notification_inbox.sql",
  "migrations/0007_catalog_genres_all_days.sql",
  "migrations/0008_circle_tag_overlays.sql",
  "migrations/0009_crawler_realtime_snapshots.sql",
  "migrations/0010_shinagaki_analysis.sql",
]
  .map((path) => readFileSync(path, "utf8"))
  .join("\n");

export interface FixtureUpdate {
  updateKind?: string;
  stateKind?: string;
  confidence?: string;
  media?: unknown[];
  /** Without them, the update has the circles of the label. */
  wcIDs?: number[];
}

export interface FixtureLabel {
  postID: string;
  handle: string;
  model: string;
  wcIDs: number[];
  result: {
    status: string;
    overall_confidence: number;
    products: unknown[];
    offers: unknown[];
    [key: string]: unknown;
  };
}

/** A catalog of an event with its circles; the last one added is active. */
export function addCatalog(
  database: DatabaseSync,
  eventNumber: number,
  versionID: string,
  sha256: string,
  wcIDs: number[],
): void {
  database.exec(`
    INSERT INTO catalog_events (comiket_no, name, created_at, updated_at)
      VALUES (${eventNumber}, 'C${eventNumber}', 1, 1)
      ON CONFLICT DO NOTHING;
    INSERT INTO catalog_versions
      (id, comiket_no, schema_version, state, claim_id, source_main_sha256,
       source_image_sha256, created_at, published_at)
      VALUES ('${versionID}', ${eventNumber}, 1, 'published',
              'claim-${versionID}', '${sha256}', '${sha256}', 1, 1);
    UPDATE catalog_events SET active_version_id = '${versionID}'
      WHERE comiket_no = ${eventNumber};
  `);
  for (const wcID of wcIDs)
    database.exec(`
      INSERT INTO catalog_stable_circles
        (comiket_no, wc_id, first_version_id, last_version_id,
         first_published_at, last_published_at)
        VALUES (${eventNumber}, ${wcID}, '${versionID}', '${versionID}', 1, 1)
        ON CONFLICT DO NOTHING;
    `);
}

/** A published crawl snapshot; the last one added is active. */
export function addCrawl(
  database: DatabaseSync,
  eventNumber: number,
  revision: string,
  generation: number,
  catalogSHA256: string,
): void {
  database.exec(`
    INSERT INTO crawler_snapshot_versions
      (event_number, revision, schema_version, generation,
       catalog_payload_sha256, matching_policy_revision, observed_at,
       update_count, object_key, object_sha256, byte_count,
       publication_cursor, published_at)
      VALUES (${eventNumber}, '${revision}', 1, ${generation},
              '${catalogSHA256}', 'fixture', 1, 1,
              'fixture/${eventNumber}/${generation}', '${revision}', 1, 1, 1);
    INSERT INTO crawler_snapshot_heads
      (event_number, revision, generation, publication_cursor,
       publication_idempotency_key, updated_at)
      VALUES (${eventNumber}, '${revision}', ${generation}, 1,
              'fixture-key-000001', 1)
      ON CONFLICT (event_number) DO UPDATE SET
        revision = excluded.revision, generation = excluded.generation;
  `);
}

/** Writes a package as `cominavi-labeling package` lays it out. */
export function writePackage(
  directory: string,
  input: {
    eventNumber: number;
    snapshotRevision: string;
    snapshotGeneration: number;
    labels: FixtureLabel[];
    manifest?: Record<string, unknown>;
    /** Replaces fields of the menu update of every post. */
    update?: FixtureUpdate;
    /** More updates of every post, as fields that differ from a menu. */
    otherUpdates?: FixtureUpdate[];
    leftOut?: string;
    neverShow?: string;
  },
): Omit<ShinagakiAnalysisImportOptions, "liveStatePath"> {
  const { eventNumber, labels, snapshotRevision, snapshotGeneration } = input;
  const results = join(directory, "output/results");
  mkdirSync(results, { recursive: true });
  const index = labels.map((label) => ({
    tweet_id: label.postID,
    tweet_url: `https://x.com/${label.handle}/status/${label.postID}`,
    author_handle: label.handle,
    model: label.model,
    status: label.result.status,
    overall_confidence: label.result.overall_confidence,
    product_count: label.result.products.length,
    offer_count: label.result.offers.length,
  }));
  for (const label of labels)
    writeFileSync(
      join(results, `${label.postID}.json`),
      JSON.stringify(label.result),
    );
  writeFileSync(
    join(directory, "output/index.jsonl"),
    `${index.map((row) => JSON.stringify(row)).join("\n")}\n`,
  );
  writeFileSync(
    join(directory, "manifest.json"),
    JSON.stringify({
      contract: "cominavi-shinagaki-label/2",
      event_number: eventNumber,
      source_snapshot_revision: snapshotRevision,
      source_snapshot_generation: snapshotGeneration,
      packaged_count: labels.length,
      ...input.manifest,
    }),
  );
  writeFileSync(
    join(directory, "package.tar"),
    JSON.stringify([eventNumber, snapshotRevision, labels]),
  );
  writeFileSync(
    join(directory, "updates.json"),
    JSON.stringify({
      publicationRevision: snapshotRevision,
      publicationGeneration: snapshotGeneration,
      updates: labels.flatMap((label) =>
        [input.update ?? {}, ...(input.otherUpdates ?? [])].map(
          (update: FixtureUpdate) => ({
            updateKind: "shinagaki_published",
            stateKind: "shinagaki",
            confidence: "high",
            ...update,
            post: {
              id: label.postID,
              author: { handle: label.handle },
              media: update.media ?? [{ key: `${label.postID}-media` }],
            },
            circles: (update.wcIDs ?? label.wcIDs).map((wcID) => ({ wcID })),
          }),
        ),
      ),
    }),
  );
  writeFileSync(join(directory, "left-out.txt"), input.leftOut ?? "9 9\n");
  writeFileSync(join(directory, "never-show.txt"), input.neverShow ?? "9\n");
  return {
    leftOutPath: join(directory, "left-out.txt"),
    neverShowPath: join(directory, "never-show.txt"),
    archivePath: join(directory, "package.tar"),
    extractedDirectory: directory,
    productionSnapshotPath: join(directory, "updates.json"),
    eventNumber,
  };
}

/** The live query on a local database, in the form that wrangler prints. */
export function writeLiveState(
  database: DatabaseSync,
  eventNumber: number,
  path: string,
): string {
  const results = database.prepare(liveStateQuery(eventNumber)).all();
  writeFileSync(
    path,
    JSON.stringify([{ results, success: true, meta: { duration: 1 } }]),
  );
  return path;
}
