import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import test from "node:test";
import { gunzipSync } from "node:zlib";

import { createHomepageApp } from "../src/api/app";
import {
  canonicalCrawlerSnapshotBytes,
  loadActiveSnapshotVersionRow,
  processPendingCrawlerSnapshotCleanup,
} from "../src/lib/server/crawler-snapshots";
import { prepareStreamedSnapshot } from "../tools/prepare-streamed-snapshot";
import {
  appendStateEvent,
  artworkEvent,
  attendanceEvent,
  catalogDigest,
  circleIDs,
  createFixture,
  eventNumber,
  fetchFeed,
  publishOverlay,
  publishSnapshot,
  snapshotOf,
} from "./realtime-reset-fixture";

const app = createHomepageApp(() => new Response("astro"));
const catalog = {
  sha256: catalogDigest,
  eventNumber,
  wcIDs: new Set<number>(circleIDs),
};
const events = () => [
  artworkEvent("10101", [101, 202]),
  attendanceEvent("30303", 303),
];
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
async function pair(cursor = 0) {
  return prepareStreamedSnapshot(
    bytes({ baseRevision: "none", snapshot: await snapshotOf(events()) }),
    cursor,
    catalog,
  );
}

function setup() {
  const f = createFixture();
  const bucket = f.bucket.binding;
  const { get, head, put } = bucket;
  const checksum = (key: string) => ({
    sha256: Uint8Array.from(
      createHash("sha256").update(f.bucket.objects.get(key)!.bytes).digest(),
    ).buffer,
  });
  Object.assign(bucket, {
    async get(key: string) {
      const result = await get(key);
      return result && { ...result, checksums: checksum(key) };
    },
    async head(key: string) {
      const result = await head(key);
      return result && { ...result, checksums: checksum(key) };
    },
    async put(
      key: string,
      body: ReadableStream<Uint8Array> | Uint8Array,
      options: R2PutOptions,
    ) {
      if (body instanceof Uint8Array) return put(key, body, options);
      assert.deepEqual(options.onlyIf, { etagDoesNotMatch: "*" });
      if (f.bucket.objects.has(key)) return null;
      const data = new Uint8Array(await new Response(body).arrayBuffer());
      assert.equal(
        createHash("sha256").update(data).digest("hex"),
        options.sha256,
      );
      return put(key, data, options);
    },
  });
  const send = async (
    p: Awaited<ReturnType<typeof pair>>,
    role: "source" | "rendered" | "activate",
    extra: Record<string, string> = {},
  ) => {
    const manifest = JSON.stringify(p.manifest);
    const key = `crawler-stream:${role}:${eventNumber}:${p.manifest.snapshot.revision}`;
    const body =
      role === "activate" ? Buffer.from(manifest) : Buffer.from(p[role]);
    const time = String(Math.floor(Date.now() / 1000));
    const signature = createHmac(
      "sha256",
      f.environment.COMINAVI_CRAWLER_SNAPSHOT_SECRET,
    )
      .update(`${time}.${key}.${manifest}`)
      .digest("hex");
    const response = await app.fetch(
      new Request(
        "http://localhost/api/v2/internal/crawler/realtime-snapshots/" + role,
        {
          method: "POST",
          body,
          headers: {
            "Idempotency-Key": key,
            "X-ComiNavi-Timestamp": time,
            "X-ComiNavi-Signature": "v1=" + signature,
            "Content-Length": String(body.byteLength),
            ...(role === "activate" ? {} : { "X-ComiNavi-Snapshot": manifest }),
            ...extra,
          },
        },
      ),
      f.environment,
      { waitUntil() {} } as unknown as ExecutionContext,
    );
    await response.text();
    return response.status;
  };
  const stage = async (p: Awaited<ReturnType<typeof pair>>) => {
    assert.equal(await send(p, "source"), 200);
    assert.equal(await send(p, "rendered"), 200);
  };
  const active = () =>
    loadActiveSnapshotVersionRow(f.database.binding, eventNumber);
  const clean = () =>
    processPendingCrawlerSnapshotCleanup(
      f.database.binding,
      bucket,
      Date.now() + 7200000,
    );
  return { f, send, stage, active, clean };
}

test("publisher validates the catalog, order, schema and revision before rendering", async () => {
  const snapshot = await snapshotOf(events());
  const prepare = () =>
    prepareStreamedSnapshot(
      bytes({ baseRevision: "none", snapshot }),
      0,
      catalog,
    );
  assert.deepEqual(
    gunzipSync((await prepare()).source),
    Buffer.from(canonicalCrawlerSnapshotBytes(snapshot)),
  );
  await assert.rejects(
    prepareStreamedSnapshot(bytes({ baseRevision: "none", snapshot }), 0, {
      ...catalog,
      wcIDs: new Set(),
    }),
    /WCID/,
  );
  snapshot.events.reverse();
  await assert.rejects(prepare(), /canonical/);
  snapshot.events.reverse();
  snapshot.events[0]!.post.text += "!";
  await assert.rejects(prepare(), /revision/);
  snapshot.events[0]!.post.occurredAt = "bad";
  await assert.rejects(prepare(), /schema/);
});

test("each signed operation binds its own manifest, size and object", async () => {
  const { f, send, active, stage } = setup(),
    p = await pair();
  assert.equal(await send(p, "source", { "X-ComiNavi-Snapshot": "{}" }), 401);
  assert.equal(
    await send(p, "activate", {
      "Idempotency-Key": "crawler-stream:source:108:other",
    }),
    401,
  );
  assert.equal(await send(p, "source", { "Content-Length": "1" }), 400);
  assert.equal(await send(p, "source", { "Content-Encoding": "gzip" }), 400);
  const forged = structuredClone(p);
  forged.manifest.source.key = "other";
  assert.equal(await send(forged, "source"), 400);
  assert.equal(f.bucket.objects.size, 0);
  assert.equal(await send(p, "activate"), 503);
  assert.equal(await send(p, "source"), 200);
  assert.equal(await send(p, "activate"), 503);
  await stage(p);
  assert.equal(f.bucket.objects.size, 2);
  const rendered = f.bucket.objects.get(p.manifest.rendered.key)!;
  rendered.bytes[0] = 0;
  assert.equal(await send(p, "activate"), 503);
  rendered.bytes = p.rendered;
  rendered.customMetadata.firstEventKey = "wrong";
  assert.equal(await send(p, "activate"), 503);
  assert.equal(await active(), null);
  assert.deepEqual(f.bucket.reads, []);
});

test("streamed and ordinary resets agree, including tag data, receipts and return to POST", async () => {
  const { f, send, active, stage, clean } = setup(),
    p = await pair();
  const baseline = createFixture();
  await publishSnapshot(baseline, events());
  await publishOverlay(f);
  await publishOverlay(baseline);
  await stage(p);
  assert.equal(await send(p, "activate"), 202);
  assert.equal(await send(p, "activate"), 200);
  const other = structuredClone(p);
  other.manifest.baseRevision = "e".repeat(64);
  assert.equal(await send(other, "activate"), 409);
  for (const query of [
    "",
    "?afterCursor=0&publicationRevision=none&tagRevision=none",
  ]) {
    const expected = await fetchFeed(baseline, query),
      actual = await fetchFeed(f, query);
    assert.equal(actual.status, 200);
    assert.equal(actual.headers.get("etag"), expected.headers.get("etag"));
    assert.deepEqual(actual.bytes, expected.bytes);
  }
  assert.equal(await clean(), 0);
  f.bucket.objects.delete(p.manifest.rendered.key);
  const broken = await fetchFeed(f, "");
  assert.equal(broken.status, 503);
  assert.match(broken.headers.get("cache-control")!, /no-store/);
  assert(!f.bucket.reads.includes(p.manifest.source.key));
  assert.equal(await send(p, "rendered"), 200);
  assert.equal(await send(p, "activate"), 200);
  await clean();
  assert.equal((await fetchFeed(f, "")).status, 200);
  await publishSnapshot(f, events(), {
    generation: 2,
    baseRevision: p.manifest.snapshot.revision,
  });
  assert.equal(await send(p, "activate"), 200);
  assert.equal((await active())?.generation, 2);
});

test("delayed cleanup cannot remove an exact restage after lease recovery", async () => {
  const { f, stage, send, active } = setup(),
    p = await pair();
  await stage(p);
  const bucket = f.bucket.binding;
  const remove = bucket.delete.bind(bucket);
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let calls = 0;
  bucket.delete = async (keys) => {
    if (++calls === 1) {
      started.resolve();
      await resume.promise;
    }
    return remove(keys);
  };
  const cleanup = (now: number) =>
    processPendingCrawlerSnapshotCleanup(f.database.binding, bucket, now);
  const now = Date.now() + 720_000;
  const first = cleanup(now);
  // A correct cleanup finishes without starting a delete.
  await Promise.race([started.promise, first]);
  try {
    await cleanup(now + 120_000);
    await stage(p);
    assert.equal(await send(p, "activate"), 202);
    assert.equal((await fetchFeed(f, "")).status, 200);
  } finally {
    resume.resolve();
    await first;
  }
  assert.equal((await active())?.generation, 1);
  assert.equal((await fetchFeed(f, "")).status, 200);
  assert.equal(f.bucket.objects.size, 2);
  assert.equal(calls, 0);
});

test("streamed uploads stay outside automatic cleanup even with stale entries", async () => {
  const { f, stage, clean } = setup(),
    p = await pair();
  await stage(p);
  const db = f.database.native;
  assert.equal(
    db.prepare("SELECT 1 FROM crawler_snapshot_object_cleanup").get(),
    undefined,
  );
  for (const part of [p.manifest.source, p.manifest.rendered]) {
    db.prepare(
      `INSERT INTO crawler_snapshot_object_cleanup
       (object_key, event_number, revision, object_sha256, available_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, 1, 1)`,
    ).run(part.key, eventNumber, p.manifest.snapshot.revision, part.sha256);
  }
  assert.equal(await clean(), 0);
  assert.equal(f.bucket.objects.size, 2);
});

test("activation rejects stale base, generation, catalog, changed cursor and interleaved states", async () => {
  const { f, send, stage, active } = setup(),
    p = await pair();
  await stage(p);
  for (const mutation of [
    { baseRevision: "a".repeat(64) },
    { snapshot: { ...p.manifest.snapshot, generation: 3 } },
    {
      snapshot: {
        ...p.manifest.snapshot,
        catalogPayloadSHA256: "b".repeat(64),
      },
    },
  ]) {
    assert.equal(
      await send(
        { ...p, manifest: { ...p.manifest, ...mutation } },
        "activate",
      ),
      409,
    );
  }
  const cursor = appendStateEvent(f, {
    eventKey: "snapshot:108:20202:attendance:v1",
    wcID: 101,
    stateKind: "attendance",
    stateValue: "attending",
  });
  assert.equal(await send(p, "activate"), 409);
  const overlapping = await pair(cursor);
  await stage(overlapping);
  assert.equal(await send(overlapping, "activate"), 409);
  assert.equal(await active(), null);
});
