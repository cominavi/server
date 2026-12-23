import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

import { createHomepageApp } from "../src/api/app";
import { realtimeResetPrerender } from "../src/api/realtime-reset";
import {
  calculateCrawlerSnapshotRevision,
  publishCrawlerSnapshot,
  type CrawlerRealtimeSnapshot,
} from "../src/lib/server/crawler-snapshots";
import {
  calculateTagOverlayRevision,
  publishTagOverlay,
  type CircleTagOverlay,
} from "../src/lib/server/tag-overlays";
import { SQLiteD1Database } from "./sqlite-d1";

/** Shared state for tests of the streamed complete-snapshot feed. */

export const eventNumber = 108;
export const catalogDigest = "c".repeat(64);
export const feedURL = `https://cominavi.net/api/v2/events/${eventNumber}/updates`;
export const circleIDs = [101, 202, 303] as const;

export type SnapshotEvent = CrawlerRealtimeSnapshot["events"][number];

export interface RealtimeUpdate {
  cursor: number;
  eventKey: string;
  updateKind: string;
  stateKind: string;
  stateValue: string;
  confidence: string;
  occurredAt: string;
  sourceRevision: number;
  post: {
    id: string;
    url?: string;
    text: string;
    author: {
      xUserID?: string;
      handle: string;
      name?: string;
      profileImageURL?: string;
    };
    media: Array<{
      key: string;
      type: string;
      role: string;
      url: string;
      previewURL?: string;
    }>;
  };
  circles: Array<{ eventNumber: number; wcID: number; circleName: string }>;
}

export interface RealtimePage {
  eventNumber: number;
  hasMore: boolean;
  publicationRevision: string;
  publicationGeneration: number;
  publicationCursor: number;
  resetRequired: boolean;
  updates: RealtimeUpdate[];
  tagOverlayStatus?: string;
  tagOverlay?: CircleTagOverlay;
}

export class MemoryBucket {
  readonly objects = new Map<
    string,
    {
      bytes: Uint8Array;
      contentType?: string;
      customMetadata: Record<string, string>;
    }
  >();
  /** Keys of every `get`, in order. */
  readonly reads: string[] = [];
  readonly writes: string[] = [];
  readonly binding = {
    get: async (key: string) => {
      this.reads.push(key);
      const stored = this.objects.get(key);
      if (!stored) return null;
      return {
        key,
        size: stored.bytes.byteLength,
        httpMetadata: { contentType: stored.contentType },
        customMetadata: { ...stored.customMetadata },
        body: new Response(Uint8Array.from(stored.bytes)).body!,
        arrayBuffer: async () => Uint8Array.from(stored.bytes).buffer,
      } as unknown as R2ObjectBody;
    },
    put: async (key: string, value: Uint8Array, options?: R2PutOptions) => {
      this.writes.push(key);
      this.objects.set(key, {
        bytes: Uint8Array.from(value),
        contentType: (options?.httpMetadata as R2HTTPMetadata | undefined)
          ?.contentType,
        customMetadata: { ...options?.customMetadata },
      });
      return this.binding.get(key);
    },
    delete: async (key: string) => {
      this.objects.delete(key);
    },
  } as unknown as R2Bucket;

  renderedKeys(): string[] {
    return [...this.objects.keys()].filter((key) =>
      key.startsWith("crawler-realtime-rendered/"),
    );
  }
}

export interface Fixture {
  database: SQLiteD1Database;
  bucket: MemoryBucket;
  environment: Cloudflare.Env;
}

export function createFixture(): Fixture {
  const database = new SQLiteD1Database(
    readdirSync("migrations")
      .filter((name) => name.endsWith(".sql"))
      .sort()
      .map((name) => readFileSync(`migrations/${name}`, "utf8"))
      .join("\n"),
  );
  database.native.exec(`
    INSERT INTO catalog_events (comiket_no, name, created_at, updated_at)
    VALUES (${eventNumber}, 'C108', 1, 1);
    INSERT INTO catalog_versions (
      id, comiket_no, schema_version, state, claim_id,
      source_main_sha256, source_image_sha256, circle_count,
      created_at, published_at
    ) VALUES (
      'c108-v1', ${eventNumber}, 1, 'published', 'claim',
      '${catalogDigest}', '${"9".repeat(64)}', ${circleIDs.length}, 1, 1
    );
    INSERT INTO catalog_dates (version_id, day, date_iso, weekday)
    VALUES ('c108-v1', 1, '2026-08-15', 6);
    UPDATE catalog_events SET active_version_id = 'c108-v1'
    WHERE comiket_no = ${eventNumber};
  `);
  for (const wcID of circleIDs) {
    database.native.exec(`
      INSERT INTO catalog_circles (
        version_id, comiket_no, wc_id, day, name, kana, pen_name,
        book_name, description
      ) VALUES ('c108-v1', ${eventNumber}, ${wcID}, 1, 'Circle ${wcID}', '', '', '', '');
      INSERT INTO catalog_stable_circles (
        comiket_no, wc_id, first_version_id, last_version_id,
        first_published_at, last_published_at
      ) VALUES (${eventNumber}, ${wcID}, 'c108-v1', 'c108-v1', 1, 1);
      INSERT INTO circles (
        comiket_no, wc_id, circle_id, circle_name, day, area_name, block_name,
        space_no, space_no_sub, location, created_at, updated_at
      ) VALUES (
        ${eventNumber}, ${wcID}, ${wcID + 1000}, 'サークル ${wcID}', 1, '東１２３壁', 'ア',
        ${wcID % 60}, 0, '東１２３壁 ア${wcID % 60}a', 1, 1
      );
    `);
  }
  const bucket = new MemoryBucket();
  return {
    database,
    bucket,
    environment: {
      COMINAVI_DB: database.binding,
      COMINAVI_CATALOGS: bucket.binding,
    } as unknown as Cloudflare.Env,
  };
}

export function artworkEvent(
  postID: string,
  wcIDs: readonly number[],
  override: Partial<SnapshotEvent> = {},
): SnapshotEvent {
  return {
    eventKey: `snapshot:${eventNumber}:${postID}:shinagaki:v1`,
    sourceRevision: 1,
    updateKind: "shinagaki_published",
    stateKind: "shinagaki",
    stateValue: postID,
    confidence: "high",
    notifiable: false,
    post: {
      id: postID,
      url: `https://x.com/Circle_${wcIDs[0]}/status/${postID}`,
      text: `C108おしながき "できました"！\n【2日目東ア30ab】 {a,b} [c] \\ 🔥`,
      occurredAt: "2026-07-31T10:52:26+00:00",
      author: {
        xUserID: "5175071",
        handle: `Circle_${wcIDs[0]}`,
        name: "サークル@2日目",
        profileImageURL: "https://pbs.twimg.com/profile_images/1/a_normal.jpg",
      },
      media: [
        {
          key: createHash("sha256").update(postID).digest("hex"),
          type: "photo",
          role: "shinagaki",
          url: `https://pbs.twimg.com/media/${postID}.jpg`,
          previewURL: `https://pbs.twimg.com/media/${postID}.jpg?name=small`,
          width: 1200,
          height: 1600,
          palette: { dominant: "#aabbcc", swatches: [[1, 2, 3], "]}"] },
          payloadSHA256: "d".repeat(64),
        },
      ],
    },
    circles: wcIDs.map((wcID) => ({
      comiketNo: eventNumber,
      wcID,
      circleID: wcID + 1000,
      circleName: `サークル ${wcID}`,
      day: 2,
      areaName: "東１２３壁",
      blockName: "ア",
      spaceNo: 30,
      spaceNoSub: 0,
      location: "東１２３壁 ア30a",
    })),
    ...override,
  };
}

/** An attendance event with only the required fields. */
export function attendanceEvent(postID: string, wcID: number): SnapshotEvent {
  return {
    eventKey: `snapshot:${eventNumber}:${postID}:attendance:v1`,
    sourceRevision: 2,
    updateKind: "attendance_absent",
    stateKind: "attendance",
    stateValue: "absent",
    confidence: "medium",
    notifiable: false,
    post: {
      id: postID,
      text: "欠席します",
      occurredAt: "2026-08-15T03:00:00Z",
      author: { handle: "circle" },
      media: [],
    },
    circles: [{ comiketNo: eventNumber, wcID }],
  };
}

export const defaultEvents = (): SnapshotEvent[] => [
  artworkEvent("2083143746695401565", [101, 202]),
  attendanceEvent("2090000000000000001", 303),
  artworkEvent("2090000000000000002", [303], {
    eventKey: `snapshot:${eventNumber}:2090000000000000002:cover:v1`,
    updateKind: "cover_published",
    stateKind: "cover",
  }),
];

export async function publishSnapshot(
  fixture: Fixture,
  events: SnapshotEvent[],
  options: {
    generation?: number;
    baseRevision?: string;
    prerender?: boolean;
  } = {},
): Promise<CrawlerRealtimeSnapshot> {
  const snapshot: CrawlerRealtimeSnapshot = {
    schemaVersion: 1,
    source: "cominavi-collector",
    eventNumber,
    revision: "0".repeat(64),
    generation: options.generation ?? 1,
    catalogPayloadSHA256: catalogDigest,
    matchingPolicyRevision: "c108-shinagaki-placement-v5",
    observedAt: "2026-08-15T03:00:00Z",
    events: [...events].sort((left, right) =>
      left.eventKey < right.eventKey ? -1 : 1,
    ),
  };
  snapshot.revision = await calculateCrawlerSnapshotRevision(snapshot);
  const rawBody = new TextEncoder().encode(
    JSON.stringify({
      baseRevision: options.baseRevision ?? "none",
      snapshot,
    }),
  );
  await publishCrawlerSnapshot(
    fixture.database.binding,
    fixture.bucket.binding,
    {
      idempotencyKey: `snapshot:c108:g${snapshot.generation}:fixture`,
      rawBody,
      payloadSHA256: createHash("sha256").update(rawBody).digest("hex"),
    },
    Date.now(),
    options.prerender === false
      ? undefined
      : realtimeResetPrerender(fixture.bucket.binding),
  );
  return snapshot;
}

export async function publishOverlay(
  fixture: Fixture,
): Promise<CircleTagOverlay> {
  const overlay: CircleTagOverlay = {
    schemaVersion: 1,
    revision: "0".repeat(64),
    catalogPayloadSHA256: catalogDigest,
    taxonomyRevision: "cominavi-c108-v1",
    matchingPolicyRevision: "keyword-evidence-v1",
    evaluatedCircleCount: circleIDs.length,
    taggedCircleCount: 2,
    terms: [
      { id: "content.r18", label: "R-18", kind: "content" },
      { id: "theme.yuri", label: "百合", kind: "theme" },
    ],
    circles: [
      { wcID: 101, tagIDs: ["content.r18"] },
      { wcID: 202, tagIDs: ["content.r18", "theme.yuri"] },
    ],
  };
  overlay.revision = await calculateTagOverlayRevision(overlay);
  const rawBody = new TextEncoder().encode(
    JSON.stringify({ eventNumber, baseRevision: "none", overlay }),
  );
  await publishTagOverlay(fixture.database.binding, fixture.bucket.binding, {
    idempotencyKey: `tag-overlay:108:${overlay.revision}`,
    rawBody,
    payloadSHA256: createHash("sha256").update(rawBody).digest("hex"),
  });
  return overlay;
}

let appendSequence = 0;

/**
 * Appends one append-log state event for a circle and makes it that circle's
 * current head, as crawler ingress does.
 */
export function appendStateEvent(
  fixture: Fixture,
  input: {
    eventKey: string;
    wcID: number;
    stateKind: "attendance" | "inventory" | "presence";
    stateValue: string;
  },
): number {
  appendSequence += 1;
  const postID = String(2_095_000_000_000_000_000n + BigInt(appendSequence));
  const occurredAt = 1_786_762_800 + appendSequence;
  const native = fixture.database.native;
  native.exec(`
    INSERT OR IGNORE INTO ingest_batches (
      id, source, idempotency_key, payload_sha256, schema_version,
      observed_at, received_at, raw_payload_json
    ) VALUES (1, 'cominavi-collector', 'realtime:fixture:batch',
      '${"2".repeat(64)}', 1, 1, 1, '{}');
    INSERT INTO social_posts (
      post_id, post_url, author_x_user_id, author_handle, author_name,
      author_profile_image_url, text, occurred_at, latest_observed_at,
      raw_post_json
    ) VALUES (
      '${postID}', 'https://x.com/circle/status/${postID}', '42', 'circle',
      'サークル', 'https://pbs.twimg.com/profile_images/2/b_normal.jpg',
      '完売しました', ${occurredAt}, ${occurredAt}, '{}'
    );
    INSERT INTO circle_update_events (
      event_key, ingest_batch_id, source, source_revision, post_id,
      update_kind, state_kind, state_value, confidence, occurred_at,
      notifiable, evidence_json, created_at
    ) VALUES (
      '${input.eventKey}', 1, 'cominavi-collector', 1, '${postID}',
      '${input.stateKind}_${input.stateValue}', '${input.stateKind}',
      '${input.stateValue}', 'high', ${occurredAt}, 1, '{}', 1
    );
  `);
  const id = Number(
    (
      native
        .prepare("SELECT id FROM circle_update_events WHERE event_key = ?")
        .get(input.eventKey) as { id: number }
    ).id,
  );
  native.exec(`
    INSERT INTO circle_update_targets (update_event_id, comiket_no, wc_id)
    VALUES (${id}, ${eventNumber}, ${input.wcID});
    INSERT INTO circle_state_heads (
      comiket_no, wc_id, state_kind, state_value, occurred_at,
      source_revision, event_key, update_event_id, updated_at
    ) VALUES (
      ${eventNumber}, ${input.wcID}, '${input.stateKind}', '${input.stateValue}',
      ${occurredAt}, 1, '${input.eventKey}', ${id}, 1
    )
    ON CONFLICT(comiket_no, wc_id, state_kind) DO UPDATE SET
      state_value = excluded.state_value,
      occurred_at = excluded.occurred_at,
      event_key = excluded.event_key,
      update_event_id = excluded.update_event_id;
  `);
  return id;
}

const executionContext = {
  waitUntil() {},
  passThroughOnException() {},
  props: {},
  exports: {},
  tracing: {},
} as unknown as ExecutionContext;

const streamedApp = createHomepageApp(() => new Response("astro"));
const generalApp = createHomepageApp(() => new Response("astro"), {
  streamRealtimeReset: false,
});

export interface FeedResponse {
  status: number;
  headers: Headers;
  bytes: Uint8Array;
  text: string;
}

async function fetchWith(
  app: typeof streamedApp,
  fixture: Fixture,
  query: string,
  headers: Record<string, string>,
  method = "GET",
): Promise<FeedResponse> {
  const response = await app.fetch(
    new Request(`${feedURL}${query}`, { headers, method }),
    fixture.environment,
    executionContext,
  );
  const bytes = new Uint8Array(await response.arrayBuffer());
  return {
    status: response.status,
    headers: response.headers,
    bytes,
    text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
  };
}

/** The response of the production app (streamed complete snapshots). */
export function fetchFeed(
  fixture: Fixture,
  query: string,
  headers: Record<string, string> = {},
  method = "GET",
): Promise<FeedResponse> {
  return fetchWith(streamedApp, fixture, query, headers, method);
}

/** The response the oRPC handler builds from the snapshot object itself. */
export function fetchGeneralFeed(
  fixture: Fixture,
  query: string,
  headers: Record<string, string> = {},
): Promise<FeedResponse> {
  return fetchWith(generalApp, fixture, query, headers);
}

/** Whether a response came from the streamed path (it has its own ETag). */
export function isStreamed(response: FeedResponse): boolean {
  return /^"reset1-[0-9a-f]{64}"$/.test(response.headers.get("ETag") ?? "");
}

/**
 * Fetches a query from both paths and requires the same status, bytes and
 * headers (the ETag aside: the streamed one is a digest of content digests).
 */
export async function assertSameAsGeneralFeed(
  fixture: Fixture,
  query: string,
): Promise<FeedResponse> {
  const streamed = await fetchFeed(fixture, query);
  const general = await fetchGeneralFeed(fixture, query);
  assert.equal(streamed.status, general.status, query);
  assert.equal(streamed.text, general.text, query);
  for (const name of [
    "Content-Type",
    "Cache-Control",
    "CDN-Cache-Control",
    "Cloudflare-CDN-Cache-Control",
    "Access-Control-Allow-Origin",
    "Access-Control-Expose-Headers",
    "X-Content-Type-Options",
  ]) {
    assert.equal(
      streamed.headers.get(name),
      general.headers.get(name),
      `${name} for ${query}`,
    );
  }
  assert.equal(
    streamed.headers.has("ETag"),
    general.headers.has("ETag"),
    `ETag presence for ${query}`,
  );
  return streamed;
}

/**
 * The acceptance rules of the shipped iOS client for one page
 * (`CominaviServiceClient.realtimeUpdates` and
 * `CominaviRealtimeStore.revalidate` at App Store 1.0.1, ios 754382de).
 */
export function assertShippedClientAccepts(
  page: RealtimePage,
  request: {
    afterCursor: number;
    publicationRevision: string;
    publicationGeneration: number;
  },
): void {
  const ordered = (left: RealtimeUpdate, right: RealtimeUpdate) =>
    left.cursor !== right.cursor
      ? left.cursor < right.cursor
      : left.eventKey < right.eventKey;
  assert.equal(page.eventNumber, eventNumber);
  for (let index = 1; index < page.updates.length; index += 1) {
    assert.ok(
      ordered(page.updates[index - 1]!, page.updates[index]!),
      `updates are ordered by cursor, then event key (index ${index})`,
    );
  }
  assert.equal(
    new Set(page.updates.map((update) => update.eventKey)).size,
    page.updates.length,
  );
  assert.match(page.publicationRevision, /^(?:none|[0-9a-f]{64})$/);
  assert.ok(page.publicationGeneration >= 0 && page.publicationCursor >= 0);
  assert.equal(
    page.publicationRevision === "none",
    page.publicationGeneration === 0,
  );
  if (page.resetRequired) {
    assert.equal(page.hasMore, false, "a reset is one complete page");
    assert.notEqual(page.publicationRevision, request.publicationRevision);
    assert.ok(page.publicationGeneration > request.publicationGeneration);
    assert.ok(
      page.updates.every((update) => update.cursor >= page.publicationCursor),
    );
  } else {
    assert.equal(page.publicationRevision, request.publicationRevision);
    assert.ok(
      page.updates.every((update) => update.cursor > request.afterCursor),
    );
  }
  assert.ok(!page.hasMore || page.updates.length > 0);
  for (const update of page.updates) {
    assert.ok(
      update.cursor > 0 ||
        (page.resetRequired &&
          page.publicationCursor === 0 &&
          update.cursor === 0),
    );
    assert.ok(update.sourceRevision > 0);
    assert.ok(update.eventKey.length > 0 && update.updateKind.length > 0);
    assert.ok(update.stateValue.length > 0);
    assert.ok(["high", "medium", "low", "unmatched"].includes(update.confidence));
    assert.ok(Number.isFinite(Date.parse(update.occurredAt)));
    assert.equal(typeof update.post.id, "string");
    assert.equal(typeof update.post.text, "string");
    assert.equal(typeof update.post.author.handle, "string");
    for (const media of update.post.media) {
      assert.equal(typeof media.key, "string");
      assert.equal(typeof media.type, "string");
      assert.equal(typeof media.role, "string");
      assert.ok(URL.canParse(media.url));
    }
    assert.ok(update.circles.length <= 20);
    for (const circle of update.circles) {
      assert.equal(circle.eventNumber, eventNumber);
      assert.ok(circle.wcID > 0);
      assert.equal(typeof circle.circleName, "string");
    }
  }
}

/**
 * The shipped client's realtime store: `refresh` runs one catch-up
 * (`CominaviRealtimeStore.revalidate`), which the app starts at most once a
 * minute. `heads` maps `wcID:stateKind` to the event key the client shows.
 */
export class ShippedClient {
  cursor = 0;
  publicationRevision = "none";
  publicationGeneration = 0;
  publicationCursor = 0;
  requests = 0;
  private current = new Map<string, RealtimeUpdate>();

  constructor(
    private readonly fixture: Fixture,
    private readonly fetchPage: typeof fetchFeed = fetchFeed,
  ) {}

  get heads(): Map<string, string> {
    return new Map(
      [...this.current].map(([key, update]) => [key, update.eventKey] as const),
    );
  }

  async refresh(): Promise<void> {
    for (let pages = 0; ; pages += 1) {
      assert.ok(pages < 50, "the catch-up terminates");
      this.requests += 1;
      const response = await this.fetchPage(
        this.fixture,
        `?afterCursor=${this.cursor}&publicationRevision=${this.publicationRevision}`,
      );
      assert.equal(response.status, 200);
      const page = JSON.parse(response.text) as RealtimePage;
      assertShippedClientAccepts(page, {
        afterCursor: this.cursor,
        publicationRevision: this.publicationRevision,
        publicationGeneration: this.publicationGeneration,
      });
      if (page.resetRequired) {
        this.current = merge(page.updates, new Map());
        this.publicationRevision = page.publicationRevision;
        this.publicationGeneration = page.publicationGeneration;
        this.publicationCursor = page.publicationCursor;
        this.cursor = page.updates.at(-1)?.cursor ?? page.publicationCursor;
      } else {
        assert.equal(page.publicationGeneration, this.publicationGeneration);
        assert.equal(page.publicationCursor, this.publicationCursor);
        this.current = merge(page.updates, this.current);
        this.cursor = page.updates.at(-1)?.cursor ?? this.cursor;
      }
      if (!page.hasMore) return;
    }
  }
}

function merge(
  updates: RealtimeUpdate[],
  into: Map<string, RealtimeUpdate>,
): Map<string, RealtimeUpdate> {
  for (const update of updates) {
    for (const circle of update.circles) {
      const key = `${circle.wcID}:${update.stateKind}`;
      const current = into.get(key);
      if (!current || isNewer(update, current)) into.set(key, update);
    }
  }
  return into;
}

function isNewer(incoming: RealtimeUpdate, current: RealtimeUpdate): boolean {
  const left = Date.parse(incoming.occurredAt);
  const right = Date.parse(current.occurredAt);
  if (left !== right) return left > right;
  if (incoming.sourceRevision !== current.sourceRevision) {
    return incoming.sourceRevision > current.sourceRevision;
  }
  return incoming.eventKey > current.eventKey;
}
