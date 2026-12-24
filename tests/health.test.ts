import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test, { beforeEach } from "node:test";
import { createHomepageApp } from "../src/api/app";
import {
  duePushScanLimit,
  loadHealthReport,
  resetHealthMemoForTests,
  serveHealth,
  type HealthReport,
} from "../src/lib/server/health";
import { SQLiteD1Database } from "./sqlite-d1";

const versionID = `c109-v1-${"a".repeat(24)}`;
const sha256 = "e".repeat(64);
const artifactBytes = 16;
const objectKey = `derived/catalogs/c109/${versionID}.sqlite`;
const now = 1_800_000_000_000;
const nowSeconds = now / 1_000;

const executionContext = {
  waitUntil() {},
  passThroughOnException() {},
  props: {},
  exports: {},
  tracing: {},
} as unknown as ExecutionContext;

beforeEach(() => resetHealthMemoForTests());

test("health reports ok with a downloadable newest catalog and names no identifiers", async () => {
  const database = migratedDatabase();
  publishCatalog(database);
  const bucket = new HeadBucket({ [objectKey]: artifactBytes });

  const report = await loadHealthReport(environment(database, bucket), now);

  assert.equal(report.status, "ok");
  assert.equal(report.database.ok, true);
  assert.deepEqual(report.catalog, {
    ok: true,
    published: [109],
    latest: {
      comiketNo: 109,
      publishedAt: "2026-12-11T14:07:00.000Z",
      artifact: "present",
    },
  });
  assert.deepEqual(report.realtime, []);
  assert.deepEqual(report.catalogRefresh, {
    queued: 0,
    leased: 0,
    oldestQueuedAt: null,
  });
  assert.deepEqual(report.push, {
    circleUpdates: { due: 0, oldestDueAt: null, scanned: 0, saturated: false },
    sharedPlans: { due: 0, oldestDueAt: null, scanned: 0, saturated: false },
  });
  assert.deepEqual(bucket.heads, [objectKey]);
  const serialized = JSON.stringify(report);
  assert.doesNotMatch(serialized, new RegExp(versionID));
  assert.doesNotMatch(serialized, new RegExp(sha256));
});

test("health reports crawler publication, queued catalog refresh and due pushes", async () => {
  const database = migratedDatabase();
  publishCatalog(database);
  const revision = "b".repeat(64);
  database.native.exec(`
    INSERT INTO crawler_snapshot_versions (
      event_number, revision, schema_version, generation,
      catalog_payload_sha256, matching_policy_revision, observed_at,
      update_count, object_key, object_sha256, byte_count,
      publication_cursor, published_at
    ) VALUES (
      109, '${revision}', 1, 7, '${"c".repeat(64)}', 'policy-1',
      ${nowSeconds - 900}, 42, 'snapshots/109/${revision}.json',
      '${"d".repeat(64)}', 1024, 310, ${nowSeconds - 600}
    );
    INSERT INTO crawler_snapshot_heads (
      event_number, revision, generation, publication_cursor,
      publication_idempotency_key, updated_at
    ) VALUES (109, '${revision}', 7, 310, 'health-test-publication-key', ${nowSeconds - 600});

    INSERT INTO user_identities (
      id, user_id, provider, provider_environment, provider_subject,
      created_at, updated_at, last_authenticated_at
    ) VALUES (1, 1, 'circlems', 'production', 'subject-1', 1, 1, 1);
    INSERT INTO catalog_refresh_jobs (
      id, user_identity_id, comiket_no, provider_circlems_event_id,
      source_md5_hint, state, created_at, updated_at
    ) VALUES (
      'job-1', 1, 109, 190, '${"f".repeat(65)}', 'queued',
      ${nowSeconds - 7200}, ${nowSeconds - 7200}
    );

    INSERT INTO push_devices (
      id, user_id, installation_id, token, token_sha256, apns_environment,
      bundle_id, created_at, updated_at, last_registered_at
    ) VALUES (
      1, 1, 'installation-1', 'token-1', '${"1".repeat(64)}', 'production',
      'llc.mikunet.cominavi', 1, 1, 1
    );
    INSERT INTO push_devices (
      id, user_id, installation_id, token, token_sha256, apns_environment,
      bundle_id, enabled, created_at, updated_at, last_registered_at
    ) VALUES (
      2, 1, 'installation-2', 'token-2', '${"2".repeat(64)}', 'production',
      'llc.mikunet.cominavi', 0, 1, 1, 1
    );
    INSERT INTO shared_plans (
      id, comiket_no, name, owner_user_id, created_at, updated_at
    ) VALUES ('plan-0000000000000000001', 109, 'Plan', 1, 1, 1);
    INSERT INTO shared_plan_events (
      id, plan_id, actor_user_id, event_type, i18n_key,
      payload_version, payload_json, created_at
    ) VALUES
      ('event-1', 'plan-0000000000000000001', 1, 'plan.updated', 'plan.updated', 1, '{}', 1),
      ('event-2', 'plan-0000000000000000001', 1, 'plan.updated', 'plan.updated', 1, '{}', 1),
      ('event-3', 'plan-0000000000000000001', 1, 'plan.updated', 'plan.updated', 1, '{}', 1);
    INSERT INTO shared_plan_notification_deliveries (
      event_id, user_id, device_id, urgency, status, available_at,
      created_at, updated_at
    ) VALUES
      ('event-1', 1, 2, 'routine', 'retry', ${nowSeconds - 9000}, 1, 1),
      ('event-1', 1, 1, 'routine', 'retry', ${nowSeconds - 60}, 1, 1),
      ('event-2', 1, 1, 'routine', 'pending', ${nowSeconds - 300}, 1, 1),
      ('event-3', 1, 1, 'routine', 'pending', ${nowSeconds + 600}, 1, 1);
  `);

  const report = await loadHealthReport(
    environment(database, new HeadBucket({ [objectKey]: artifactBytes })),
    now,
  );

  assert.equal(report.status, "ok");
  assert.deepEqual(report.realtime, [
    {
      eventNumber: 109,
      generation: 7,
      publicationCursor: 310,
      updateCount: 42,
      publishedAt: new Date(now - 600_000).toISOString(),
      observedAt: new Date(now - 900_000).toISOString(),
    },
  ]);
  assert.deepEqual(report.catalogRefresh, {
    queued: 1,
    leased: 0,
    oldestQueuedAt: new Date(now - 7_200_000).toISOString(),
  });
  // The delivery that is not yet due does not count. Neither does the old
  // one of the disabled device: the cron never hands it to the queue, so it
  // is no backlog. It is still visible as a scanned row.
  assert.deepEqual(report.push?.sharedPlans, {
    due: 2,
    oldestDueAt: new Date(now - 300_000).toISOString(),
    scanned: 3,
    saturated: false,
  });
  assert.deepEqual(report.push?.circleUpdates, {
    due: 0,
    oldestDueAt: null,
    scanned: 0,
    saturated: false,
  });
});

test("a full scan is reported as saturated, so due 0 cannot pass for no backlog", async () => {
  const database = migratedDatabase();
  publishCatalog(database);
  database.native.exec(`
    INSERT INTO push_devices (
      id, user_id, installation_id, token, token_sha256, apns_environment,
      bundle_id, enabled, created_at, updated_at, last_registered_at
    ) VALUES
      (1, 1, 'installation-1', 'token-1', '${"1".repeat(64)}', 'production',
       'llc.mikunet.cominavi', 1, 1, 1, 1),
      (2, 1, 'installation-2', 'token-2', '${"2".repeat(64)}', 'production',
       'llc.mikunet.cominavi', 0, 1, 1, 1);
    INSERT INTO shared_plans (
      id, comiket_no, name, owner_user_id, created_at, updated_at
    ) VALUES ('plan-0000000000000000001', 109, 'Plan', 1, 1, 1);
  `);
  const addDelivery = (
    index: number,
    device: number,
    status: string,
    ageSeconds: number,
  ) =>
    database.native.exec(`
      INSERT INTO shared_plan_events (
        id, plan_id, actor_user_id, event_type, i18n_key,
        payload_version, payload_json, created_at
      ) VALUES (
        'event-${index}', 'plan-0000000000000000001', 1, 'plan.updated',
        'plan.updated', 1, '{}', 1
      );
      INSERT INTO shared_plan_notification_deliveries (
        event_id, user_id, device_id, urgency, status, available_at,
        created_at, updated_at
      ) VALUES (
        'event-${index}', 1, ${device}, 'routine', '${status}',
        ${nowSeconds - ageSeconds}, 1, 1
      );
    `);
  const load = async () =>
    (
      await loadHealthReport(
        environment(database, new HeadBucket({ [objectKey]: artifactBytes })),
        now,
      )
    ).push?.sharedPlans;

  // Old rows of a disabled device, one short of the limit: the deliverable
  // row is still inside the scan...
  for (let index = 1; index < duePushScanLimit; index += 1) {
    addDelivery(index, 2, "retry", 9_000);
  }
  assert.deepEqual(await load(), {
    due: 0,
    oldestDueAt: null,
    scanned: duePushScanLimit - 1,
    saturated: false,
  });

  // ...and one more fills it. The delivery that waits for ten minutes is out
  // of reach, and the report says that it cannot know.
  addDelivery(duePushScanLimit, 2, "retry", 9_000);
  addDelivery(duePushScanLimit + 1, 1, "retry", 600);
  assert.deepEqual(await load(), {
    due: 0,
    oldestDueAt: null,
    scanned: duePushScanLimit,
    saturated: true,
  });

  // The other status has its own scan. Now `due` is above 0, and the older
  // delivery of 600 s is still missed: only `saturated` tells the reader.
  addDelivery(duePushScanLimit + 2, 1, "pending", 300);
  assert.deepEqual(await load(), {
    due: 1,
    oldestDueAt: new Date(now - 300_000).toISOString(),
    scanned: duePushScanLimit + 1,
    saturated: true,
  });
});

test("health is down without a published catalog, without its artifact, or without the database", async () => {
  const empty = migratedDatabase();
  const none = await loadHealthReport(
    environment(empty, new HeadBucket({})),
    now,
  );
  assert.equal(none.status, "down");
  assert.equal(none.database.ok, true);
  assert.deepEqual(none.catalog, { ok: false, published: [], latest: null });

  const published = migratedDatabase();
  publishCatalog(published);
  // The same conditions as the download route: an object that the route
  // would refuse must not count as present.
  for (const bucket of [
    new HeadBucket({}),
    new HeadBucket({ [objectKey]: artifactBytes - 1 }),
    new HeadBucket({ [objectKey]: artifactBytes }, { sha256: "0".repeat(64) }),
    new HeadBucket({ [objectKey]: artifactBytes }, { visibility: "public" }),
  ]) {
    const missing = await loadHealthReport(environment(published, bucket), now);
    assert.equal(missing.status, "down");
    assert.equal(missing.catalog.latest?.artifact, "missing");
  }

  const logged: unknown[] = [];
  const originalError = console.error;
  console.error = (...values: unknown[]) => logged.push(...values);
  try {
    const broken = await loadHealthReport(
      {
        COMINAVI_DB: {
          prepare() {
            throw new Error("D1_ERROR: secret detail");
          },
        } as unknown as D1Database,
        COMINAVI_CATALOG_DOWNLOADS: new HeadBucket({}).binding,
      },
      now,
    );
    assert.equal(broken.status, "down");
    assert.equal(broken.database.ok, false);
    assert.equal(broken.push, null);
    assert.doesNotMatch(JSON.stringify(broken), /secret detail/);
    assert.equal(
      (logged[0] as { event?: string } | undefined)?.event,
      "health_check_failed",
    );
  } finally {
    console.error = originalError;
  }
});

test("the public route answers 200 or 503 uncached and memoizes one probe per isolate", async () => {
  const database = migratedDatabase();
  publishCatalog(database);
  const bucket = new HeadBucket({ [objectKey]: artifactBytes });
  const app = createHomepageApp(() => new Response("astro"));
  const env = environment(database, bucket) as unknown as Cloudflare.Env;

  const response = await app.fetch(
    new Request("https://cominavi.net/api/v2/health"),
    env,
    executionContext,
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("CDN-Cache-Control"), "no-store");
  assert.match(
    response.headers.get("Content-Type") ?? "",
    /^application\/json/,
  );
  const body = await response.json<HealthReport>();
  assert.equal(body.status, "ok");
  assert.equal(body.catalog.latest?.comiketNo, 109);

  // A second request inside the memo window costs no D1 or R2 call.
  const head = await app.fetch(
    new Request("https://cominavi.net/api/v2/health", { method: "HEAD" }),
    env,
    executionContext,
  );
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  assert.equal(bucket.heads.length, 1);

  // After the window the probe runs again and sees the missing object.
  const later = await serveHealth(
    new Request("https://cominavi.net/api/v2/health"),
    environment(database, new HeadBucket({})),
    Date.now() + 60_000,
  );
  assert.equal(later.status, 503);
  assert.equal((await later.json<HealthReport>()).status, "down");
});

test("a burst after the memo window starts one probe and gets the last settled report", async () => {
  const database = migratedDatabase();
  publishCatalog(database);
  const request = () => new Request("https://cominavi.net/api/v2/health");
  const bucket = new HeadBucket({ [objectKey]: artifactBytes });
  const env = environment(database, bucket);
  const at = async (response: Promise<Response>) =>
    (await (await response).json<HealthReport>()).checkedAt;
  const iso = (milliseconds: number) => new Date(milliseconds).toISOString();

  await serveHealth(request(), env, now);
  assert.equal(bucket.heads.length, 1);

  // The first request after the window probes; the others do not wait for it.
  const release = bucket.hold();
  const first = serveHealth(request(), env, now + 11_000);
  await bucket.reached(2);
  for (let index = 0; index < 5; index += 1) {
    assert.equal(await at(serveHealth(request(), env, now + 11_100)), iso(now));
  }

  // A probe that does not settle in time, for example one whose request was
  // canceled, does not block the next one. That one settles first here, and
  // the older probe must not replace its report afterwards.
  const releaseSecond = bucket.hold();
  const second = serveHealth(request(), env, now + 17_000);
  await bucket.reached(3);
  releaseSecond();
  assert.equal(await at(second), iso(now + 17_000));
  release();
  assert.equal(await at(first), iso(now + 11_000));
  assert.equal(
    await at(serveHealth(request(), env, now + 18_000)),
    iso(now + 17_000),
  );
  assert.equal(bucket.heads.length, 3);

  // An old report is not served in place of a probe.
  const releaseLate = bucket.hold();
  const late = [
    serveHealth(request(), env, now + 3_600_000),
    serveHealth(request(), env, now + 3_600_000),
  ];
  releaseLate();
  for (const response of late) {
    assert.equal(await at(response), iso(now + 3_600_000));
  }
  assert.equal(bucket.heads.length, 5);
});

// The limit makes a regression fail here; without it the test waits for ever.
test(
  "a database that hangs gives 503 in time and ends the last good report",
  { timeout: 5_000 },
  async (t) => {
    const database = migratedDatabase();
    publishCatalog(database);
    const bucket = new HeadBucket({ [objectKey]: artifactBytes });
    const request = () => new Request("https://cominavi.net/api/v2/health");
    const good = await serveHealth(
      request(),
      environment(database, bucket),
      now,
    );
    assert.equal(good.status, 200);

    t.mock.timers.enable({ apis: ["setTimeout"] });
    t.mock.method(console, "error", () => {});
    let statements = 0;
    const never = new Promise<never>(() => {});
    const statement = {
      bind: () => statement,
      all: () => never,
      raw: () => never,
      first: () => never,
      run: () => never,
    };
    const hanging = {
      COMINAVI_DB: {
        prepare: () => {
          statements += 1;
          return statement;
        },
      } as unknown as D1Database,
      COMINAVI_CATALOG_DOWNLOADS: bucket.binding,
    };
    const probe = serveHealth(request(), hanging, now + 11_000);
    t.mock.timers.tick(4_000);
    const response = await probe;
    assert.equal(response.status, 503);
    const report = await response.json<HealthReport>();
    assert.equal(report.status, "down");
    assert.equal(report.database.ok, false);

    // The failed report is the memo now: no "ok" and no new query.
    const before = statements;
    assert.ok(before > 0);
    const next = await serveHealth(request(), hanging, now + 15_500);
    assert.equal(next.status, 503);
    assert.equal(statements, before);
  },
);

function environment(database: SQLiteD1Database, bucket: HeadBucket) {
  return {
    COMINAVI_DB: database.binding,
    COMINAVI_CATALOG_DOWNLOADS: bucket.binding,
  };
}

function migratedDatabase(): SQLiteD1Database {
  const database = new SQLiteD1Database(
    readdirSync("migrations")
      .filter((name) => name.endsWith(".sql"))
      .sort()
      .map((name) => readFileSync(`migrations/${name}`, "utf8"))
      .join("\n"),
  );
  database.native.exec(`
    INSERT INTO users (
      id, public_id, display_name, auth_version, deletion_pending_at,
      created_at, updated_at, last_authenticated_at
    ) VALUES (
      1, '0123456789abcdef0123456789abcdef', 'Health User', 1, NULL, 1, 1, 1
    );
  `);
  return database;
}

function publishCatalog(database: SQLiteD1Database): void {
  // 2026-12-11T14:07:00Z
  const publishedAt = 1_796_998_020;
  database.native.exec(`
    INSERT INTO catalog_events (comiket_no, name, active_version_id, created_at, updated_at)
    VALUES (109, 'Comic Market 109', '${versionID}', 1, 1);
    INSERT INTO catalog_versions (
      id, comiket_no, schema_version, state, claim_id,
      source_main_sha256, source_image_sha256, derived_sha256, derived_bytes,
      created_at, published_at
    ) VALUES (
      '${versionID}', 109, 1, 'published',
      '11111111-1111-4111-8111-111111111111', '${"c".repeat(64)}',
      '${"d".repeat(64)}', '${sha256}', ${artifactBytes}, 1, ${publishedAt}
    );
    INSERT INTO catalog_artifacts (
      version_id, kind, visibility, object_key, sha256, byte_count,
      content_type, created_at
    ) VALUES (
      '${versionID}', 'derived_catalog', 'authenticated_download',
      '${objectKey}', '${sha256}', ${artifactBytes},
      'application/vnd.cominavi.catalog-v1+sqlite', 1
    );
  `);
}

class HeadBucket {
  readonly heads: string[] = [];
  readonly binding: R2Bucket;
  private gate: Promise<void> = Promise.resolve();

  private readonly arrived: Array<() => void> = [];

  /** Resolves when `head` was called this many times. */
  async reached(count: number): Promise<void> {
    while (this.heads.length < count) {
      await new Promise<void>((resolve) => this.arrived.push(resolve));
    }
  }

  /** Lets `head` wait until the returned function is called. */
  hold(): () => void {
    let release = () => {};
    this.gate = new Promise((resolve) => {
      release = resolve;
    });
    return release;
  }

  constructor(
    objects: Readonly<Record<string, number>>,
    metadata: Readonly<Record<string, string>> = {},
  ) {
    this.binding = {
      head: async (key: string) => {
        this.heads.push(key);
        const gate = this.gate;
        this.arrived.splice(0).forEach((notify) => notify());
        await gate;
        return key in objects
          ? {
              size: objects[key],
              httpMetadata: {
                contentType: "application/vnd.cominavi.catalog-v1+sqlite",
              },
              customMetadata: {
                sha256,
                visibility: "authenticated_download",
                ...metadata,
              },
            }
          : null;
      },
      get: async () => {
        throw new Error("the health probe must not download the catalog");
      },
    } as unknown as R2Bucket;
  }
}
