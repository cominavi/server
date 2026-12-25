import assert from "node:assert/strict";
import test from "node:test";

import {
  decodeSnapshotEventSlice,
  renderedSnapshotCapacity,
  renderSnapshotUpdates,
  renderedSnapshotObjectKey,
  snapshotEventSlices,
} from "../src/lib/server/realtime-snapshot-render";
import {
  prerenderRealtimeReset,
  shouldReportRealtimeResetFailure,
} from "../src/api/realtime-reset";
import { processPendingCrawlerSnapshotCleanup } from "../src/lib/server/crawler-snapshots";
import { canonicalTagOverlayJSON } from "../src/lib/server/tag-overlays";
import {
  appendStateEvent,
  artworkEvent,
  assertSameAsGeneralFeed,
  attendanceEvent,
  assertShippedClientAccepts,
  createFixture,
  declaredLengths,
  defaultEvents,
  eventNumber,
  fetchFeed,
  fetchGeneralFeed,
  isStreamed,
  openFeed,
  postSnapshot,
  publishOverlay,
  publishSnapshot,
  settleBackground,
  ShippedClient,
  snapshotOf,
  type RealtimePage,
} from "./realtime-reset-fixture";

const stale = "a".repeat(64);
const firstLaunch = "?afterCursor=0&publicationRevision=none";

test("a streamed complete snapshot is byte-identical to the oRPC handler's response", async () => {
  const fixture = createFixture();
  // Append-log state before the publication: one head and one superseded.
  appendStateEvent(fixture, {
    eventKey: "twitterapi:1:presence_present:v1:" + "1".repeat(64),
    wcID: 101,
    stateKind: "presence",
    stateValue: "present",
  });
  appendStateEvent(fixture, {
    eventKey: "twitterapi:2:inventory_sold_out:v1:" + "2".repeat(64),
    wcID: 202,
    stateKind: "inventory",
    stateValue: "sold_out",
  });
  appendStateEvent(fixture, {
    eventKey: "twitterapi:3:presence_closed:v1:" + "3".repeat(64),
    wcID: 101,
    stateKind: "presence",
    stateValue: "closed",
  });
  const snapshot = await publishSnapshot(fixture, defaultEvents());
  // And state after it, which a reset sends as its delta tail.
  appendStateEvent(fixture, {
    eventKey: "twitterapi:4:inventory_low_stock:v1:" + "4".repeat(64),
    wcID: 303,
    stateKind: "inventory",
    stateValue: "low_stock",
  });
  const overlay = await publishOverlay(fixture);

  const queries = [
    "",
    "?afterCursor=0",
    firstLaunch,
    `?afterCursor=7&publicationRevision=${stale}`,
    `${firstLaunch}&tagRevision=none`,
    `${firstLaunch}&tagRevision=${overlay.revision}`,
    `${firstLaunch}&tagRevision=${"e".repeat(64)}`,
    "?tagRevision=none",
    `?publicationRevision=${stale}&tagRevision=${overlay.revision}`,
  ];
  for (const query of queries) {
    const response = await assertSameAsGeneralFeed(fixture, query);
    assert.equal(response.status, 200, query);
    const page = JSON.parse(response.text) as RealtimePage;
    assert.equal(page.publicationRevision, snapshot.revision);
    assert.deepEqual(
      page.updates.map((update) => [update.cursor, update.eventKey]),
      [
        [3, "snapshot:108:2083143746695401565:shinagaki:v1"],
        [3, "snapshot:108:2090000000000000001:attendance:v1"],
        [3, "snapshot:108:2090000000000000002:cover:v1"],
        [3, "twitterapi:2:inventory_sold_out:v1:" + "2".repeat(64)],
        [3, "twitterapi:3:presence_closed:v1:" + "3".repeat(64)],
        [4, "twitterapi:4:inventory_low_stock:v1:" + "4".repeat(64)],
      ],
      query,
    );
    // Only the unknown tag revision is a transient, uncached answer.
    assert.equal(isStreamed(response), !query.includes("e".repeat(64)), query);
    if (query.includes("publicationRevision=")) {
      assert.equal(page.resetRequired, true);
      assertShippedClientAccepts(page, {
        afterCursor: 0,
        publicationRevision: query.includes(stale) ? stale : "none",
        publicationGeneration: 0,
      });
    } else {
      assert.equal(page.resetRequired, false);
    }
  }

  const withOverlay = JSON.parse(
    (await fetchFeed(fixture, `${firstLaunch}&tagRevision=none`)).text,
  ) as RealtimePage;
  assert.equal(withOverlay.tagOverlayStatus, "current");
  assert.deepEqual(withOverlay.tagOverlay, overlay);
  const current = JSON.parse(
    (await fetchFeed(fixture, `${firstLaunch}&tagRevision=${overlay.revision}`))
      .text,
  ) as RealtimePage;
  assert.equal(current.tagOverlayStatus, "current");
  assert.equal(current.tagOverlay, undefined);
  fixture.bucket.reads.length = 0;
  const invalidated = await fetchFeed(
    fixture,
    `${firstLaunch}&tagRevision=${"e".repeat(64)}`,
  );
  // The general handler would have read the snapshot object.
  assert.ok(
    fixture.bucket.reads.every((key) => !key.startsWith("crawler-realtime/")),
  );
  assert.equal(invalidated.headers.get("Cache-Control"), "private, no-store");
  assert.equal(invalidated.headers.get("ETag"), null);
  assert.match(invalidated.text, /"tagOverlayStatus":"invalidated"\}$/);

  // An incremental page is not a complete snapshot; the handler serves it.
  const incremental = await assertSameAsGeneralFeed(
    fixture,
    `?afterCursor=3&publicationRevision=${snapshot.revision}`,
  );
  assert.equal(isStreamed(incremental), false);
  assert.deepEqual(
    (JSON.parse(incremental.text) as RealtimePage).updates.map(
      (update) => update.cursor,
    ),
    [4],
  );
});

test("the stored tag overlay object is the public tagOverlay member", async () => {
  const fixture = createFixture();
  await publishSnapshot(fixture, defaultEvents());
  const overlay = await publishOverlay(fixture);
  const response = await fetchFeed(fixture, `${firstLaunch}&tagRevision=none`);
  assert.ok(
    response.text.endsWith(
      `,"tagOverlayStatus":"current","tagOverlay":${canonicalTagOverlayJSON(overlay)}}`,
    ),
  );
});

test("an empty snapshot and a snapshot without append-log rows stream valid JSON", async () => {
  for (const events of [[], defaultEvents().slice(0, 1)]) {
    const fixture = createFixture();
    const snapshot = await publishSnapshot(fixture, events);
    for (const query of ["", firstLaunch, `${firstLaunch}&tagRevision=none`]) {
      const response = await assertSameAsGeneralFeed(fixture, query);
      assert.equal(isStreamed(response), true);
      const page = JSON.parse(response.text) as RealtimePage;
      assert.equal(page.updates.length, events.length);
      assert.equal(page.publicationRevision, snapshot.revision);
    }
    // With no snapshot events, append-log rows are the whole update list.
    appendStateEvent(fixture, {
      eventKey: "twitterapi:9:presence_present:v1:" + "9".repeat(64),
      wcID: 101,
      stateKind: "presence",
      stateValue: "present",
    });
    const response = await assertSameAsGeneralFeed(fixture, firstLaunch);
    assert.equal(
      (JSON.parse(response.text) as RealtimePage).updates.length,
      events.length + 1,
    );
  }
});

test("a rendered feed is written at publication and reused without reading the snapshot", async () => {
  const fixture = createFixture();
  const snapshot = await publishSnapshot(fixture, defaultEvents());
  const renderedKey = renderedSnapshotObjectKey({
    eventNumber,
    revision: snapshot.revision,
    publicationCursor: 0,
  });
  assert.deepEqual(fixture.bucket.renderedKeys(), [renderedKey]);

  fixture.bucket.reads.length = 0;
  const first = await fetchFeed(fixture, firstLaunch);
  assert.equal(first.status, 200);
  assert.deepEqual(fixture.bucket.reads, [renderedKey]);
  assert.equal(first.headers.get("Content-Type"), "application/json");

  // A matching conditional request needs no body from R2 at all.
  const etag = first.headers.get("ETag")!;
  for (const validator of [etag, `W/${etag}`, `"other", W/${etag}`]) {
    const unchanged = await fetchFeed(fixture, firstLaunch, {
      "If-None-Match": validator,
    });
    assert.equal(unchanged.status, 304);
    assert.equal(unchanged.bytes.byteLength, 0);
    assert.equal(unchanged.headers.get("ETag"), etag);
    assert.match(unchanged.headers.get("Cache-Control") ?? "", /max-age=60/);
  }
  assert.equal(
    (await fetchFeed(fixture, firstLaunch, { "If-None-Match": '"other"' }))
      .status,
    200,
  );
});

test("a HEAD request gets the headers of the complete snapshot without a body", async () => {
  const fixture = createFixture();
  await publishSnapshot(fixture, defaultEvents());
  const get = await fetchFeed(fixture, firstLaunch);
  fixture.bucket.reads.length = 0;
  const head = await fetchFeed(fixture, firstLaunch, {}, "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.bytes.byteLength, 0);
  assert.equal(head.headers.get("ETag"), get.headers.get("ETag"));
  assert.equal(
    head.headers.get("Cache-Control"),
    get.headers.get("Cache-Control"),
  );
  // Only the rendered object was opened; the snapshot was not parsed.
  assert.equal(fixture.bucket.reads.length, 1);
  assert.match(fixture.bucket.reads[0]!, /^crawler-realtime-rendered\//);
});

test("the rendered format is pinned to its renderer version", async () => {
  // Rendered objects outlive deployments. If this JSON changes, increase
  // `rendererVersion` in realtime-snapshot-render.ts and then update these
  // literals, so that objects from older code are rendered again.
  const fixture = createFixture();
  const snapshot = await publishSnapshot(fixture, [
    artworkEvent("2083143746695401565", [101]),
    attendanceEvent("2090000000000000001", 303),
  ]);
  const key = renderedSnapshotObjectKey({
    eventNumber,
    revision: snapshot.revision,
    publicationCursor: 0,
  });
  assert.match(key, /^crawler-realtime-rendered\/v1\/events\/108\/sha256\//);
  assert.equal(
    new TextDecoder().decode(fixture.bucket.objects.get(key)!.bytes),
    // An artwork event with every optional field.
    String.raw`{"cursor":0,"eventKey":"snapshot:108:2083143746695401565:shinagaki:v1",` +
      '"updateKind":"shinagaki_published","stateKind":"shinagaki",' +
      '"stateValue":"2083143746695401565","confidence":"high",' +
      '"occurredAt":"2026-07-31T10:52:26+00:00","sourceRevision":1,' +
      '"post":{"id":"2083143746695401565",' +
      '"url":"https://x.com/Circle_101/status/2083143746695401565",' +
      String.raw`"text":"C108おしながき \"できました\"！\n【2日目東ア30ab】 {a,b} [c] \\ 🔥",` +
      '"author":{"xUserID":"5175071","handle":"Circle_101",' +
      '"name":"サークル@2日目",' +
      '"profileImageURL":"https://pbs.twimg.com/profile_images/1/a_normal.jpg"},' +
      '"media":[{"key":"76d021e5f6096ed514b7b683847f3a2671939821fbca6b53af3f5400acab71e9",' +
      '"type":"photo","role":"shinagaki",' +
      '"url":"https://pbs.twimg.com/media/2083143746695401565.jpg",' +
      '"previewURL":"https://pbs.twimg.com/media/2083143746695401565.jpg?name=small",' +
      '"width":1200,"height":1600,' +
      '"palette":{"dominant":"#aabbcc","swatches":[[1,2,3],"]}"]},' +
      `"payloadSHA256":"${"d".repeat(64)}"}]},` +
      '"circles":[{"eventNumber":108,"wcID":101,"circleID":1101,' +
      '"circleName":"サークル 101","day":2,"areaName":"東１２３壁",' +
      '"blockName":"ア","spaceNo":30,"spaceNoSub":0,' +
      '"location":"東１２３壁 ア30a"}]},' +
      // An attendance event with only the required fields.
      '{"cursor":0,"eventKey":"snapshot:108:2090000000000000001:attendance:v1",' +
      '"updateKind":"attendance_absent","stateKind":"attendance",' +
      '"stateValue":"absent","confidence":"medium",' +
      '"occurredAt":"2026-08-15T03:00:00Z","sourceRevision":2,' +
      '"post":{"id":"2090000000000000001","text":"欠席します",' +
      '"author":{"handle":"circle"},"media":[]},' +
      '"circles":[{"eventNumber":108,"wcID":303,"circleName":""}]}',
  );
});

test("the ETag changes exactly when the response bytes change", async () => {
  const fixture = createFixture();
  await publishSnapshot(fixture, defaultEvents());
  const etagOf = async (query: string) => {
    const response = await fetchFeed(fixture, query);
    assert.equal(isStreamed(response), true);
    return [response.headers.get("ETag")!, response.text] as const;
  };
  const withTags = `${firstLaunch}&tagRevision=none`;
  const [resetETag, resetText] = await etagOf(firstLaunch);
  const [legacyETag] = await etagOf("");
  const [absentETag] = await etagOf(withTags);
  assert.equal(new Set([resetETag, legacyETag, absentETag]).size, 3);
  assert.deepEqual(await etagOf(firstLaunch), [resetETag, resetText]);
  // Another stale caller receives the same bytes under the same validator.
  assert.deepEqual(
    await etagOf(`?afterCursor=5&publicationRevision=${"b".repeat(64)}`),
    [resetETag, resetText],
  );

  const stateID = appendStateEvent(fixture, {
    eventKey: "twitterapi:5:presence_present:v1:" + "5".repeat(64),
    wcID: 101,
    stateKind: "presence",
    stateValue: "present",
  });
  const [afterAppend] = await etagOf(firstLaunch);
  assert.notEqual(afterAppend, resetETag);

  // Mutable catalog data joined into an append-log row changes the bytes.
  fixture.database.native.exec(
    "UPDATE circles SET circle_name = 'Renamed' WHERE wc_id = 101",
  );
  const [afterRename, renamedText] = await etagOf(firstLaunch);
  assert.notEqual(afterRename, afterAppend);
  assert.match(renamedText, /"circleName":"Renamed"/);
  assert.ok(stateID > 0);

  const overlay = await publishOverlay(fixture);
  const [withOverlayETag] = await etagOf(withTags);
  assert.notEqual(withOverlayETag, absentETag);
  const [currentETag] = await etagOf(
    `${firstLaunch}&tagRevision=${overlay.revision}`,
  );
  assert.notEqual(currentETag, withOverlayETag);

  const next = await publishSnapshot(fixture, defaultEvents().slice(0, 2), {
    generation: 2,
    baseRevision: (JSON.parse(resetText) as RealtimePage).publicationRevision,
  });
  const [afterPublication, publishedText] = await etagOf(firstLaunch);
  assert.notEqual(afterPublication, afterRename);
  assert.equal(
    (JSON.parse(publishedText) as RealtimePage).publicationRevision,
    next.revision,
  );
});

test("a missing rendered feed is rebuilt from the snapshot object and stored", async () => {
  const fixture = createFixture();
  // As for a snapshot that was published before this code was deployed.
  const snapshot = await publishSnapshot(fixture, defaultEvents(), {
    prerender: false,
  });
  assert.deepEqual(fixture.bucket.renderedKeys(), []);
  const general = await fetchGeneralFeed(fixture, firstLaunch);

  const rebuilt = await fetchFeed(fixture, firstLaunch);
  assert.equal(rebuilt.text, general.text);
  assert.equal(isStreamed(rebuilt), true);
  const renderedKey = renderedSnapshotObjectKey({
    eventNumber,
    revision: snapshot.revision,
    publicationCursor: 0,
  });
  assert.deepEqual(fixture.bucket.renderedKeys(), [renderedKey]);

  // The stored object is the one publication would have written.
  const lazilyRendered = fixture.bucket.objects.get(renderedKey)!;
  const eager = createFixture();
  await publishSnapshot(eager, defaultEvents());
  const eagerlyRendered = eager.bucket.objects.get(renderedKey)!;
  assert.deepEqual(lazilyRendered.bytes, eagerlyRendered.bytes);
  assert.deepEqual(
    lazilyRendered.customMetadata,
    eagerlyRendered.customMetadata,
  );

  fixture.bucket.reads.length = 0;
  const reused = await fetchFeed(fixture, firstLaunch);
  assert.equal(reused.text, general.text);
  assert.equal(reused.headers.get("ETag"), rebuilt.headers.get("ETag"));
  assert.deepEqual(fixture.bucket.reads, [renderedKey]);

  // A rendered object for other content is ignored and replaced.
  lazilyRendered.customMetadata.updateCount = "99";
  const replaced = await fetchFeed(fixture, firstLaunch);
  assert.equal(replaced.text, general.text);
  assert.equal(
    fixture.bucket.objects.get(renderedKey)!.customMetadata.updateCount,
    "3",
  );
});

test("publication and rebuild render the same bytes from unsorted publisher JSON", async () => {
  const published = createFixture();
  const snapshot = await snapshotOf(defaultEvents());
  assert.deepEqual(
    Object.keys(snapshot.events[0]!.post.media[0]!.palette as object),
    ["swatches", "dominant"],
  );
  assert.equal((await postSnapshot(published, snapshot)).status, 202);
  await settleBackground();
  const [key] = published.bucket.renderedKeys();
  const eager = published.bucket.objects.get(key!)!;
  const served = await assertSameAsGeneralFeed(published, firstLaunch);
  assert.match(served.text, /"palette":\{"dominant":"#aabbcc","swatches":/);

  published.bucket.objects.delete(key!);
  const rebuilt = await assertSameAsGeneralFeed(published, firstLaunch);
  assert.equal(rebuilt.headers.get("ETag"), served.headers.get("ETag"));
  const lazy = published.bucket.objects.get(key!)!;
  assert.deepEqual(lazy.bytes, eager.bytes);
  assert.deepEqual(lazy.customMetadata, eager.customMetadata);
});

test("a feed that is larger than its snapshot is rendered into one buffer", async () => {
  const fixture = createFixture();
  const events = Array.from({ length: 200 }, (_, index) =>
    attendanceEvent(String(2090000000000000000n + BigInt(index)), 303),
  );
  const sizes = new Map<string, { bytes: number; buffer: number }>();
  const { put } = fixture.bucket.binding;
  fixture.bucket.binding.put = (async (
    key: string,
    value: Uint8Array,
    options,
  ) => {
    sizes.set(key, {
      bytes: value.byteLength,
      buffer: value.buffer.byteLength,
    });
    return put(key, value, options);
  }) as typeof put;
  await publishSnapshot(fixture, events);
  await settleBackground();

  const [renderedKey] = fixture.bucket.renderedKeys();
  const rendered = sizes.get(renderedKey!)!;
  const [stored] = [...sizes].flatMap(([key, size]) =>
    key === renderedKey ? [] : [size],
  );
  assert.equal(sizes.size, 2);
  assert.ok(rendered.bytes > stored!.bytes);
  // A second buffer would be at least a quarter larger than the first.
  assert.equal(
    rendered.buffer,
    renderedSnapshotCapacity({
      byteCount: stored!.bytes,
      updateCount: events.length,
    }),
  );
  await assertSameAsGeneralFeed(fixture, firstLaunch);
});

test("the publication is active before it is rendered and survives a failed render", async () => {
  const fixture = createFixture();
  const snapshot = await snapshotOf(defaultEvents());
  let activeAtRender: unknown;
  const put = fixture.bucket.binding.put;
  fixture.bucket.binding.put = (async (key: string, ...rest: [Uint8Array]) => {
    if (key.startsWith("crawler-realtime-rendered/")) {
      activeAtRender = fixture.database.native
        .prepare("SELECT revision FROM crawler_snapshot_heads")
        .get();
      throw new Error("R2 is unavailable.");
    }
    return put(key, ...rest);
  }) as typeof put;
  assert.equal((await postSnapshot(fixture, snapshot)).status, 202);
  await settleBackground();
  assert.equal(
    (activeAtRender as { revision: string }).revision,
    snapshot.revision,
  );
  assert.deepEqual(fixture.bucket.renderedKeys(), []);

  // The publisher's retry is a replay, and it renders what is missing.
  fixture.bucket.binding.put = put;
  assert.equal((await postSnapshot(fixture, snapshot)).status, 200);
  await settleBackground();
  assert.equal(fixture.bucket.renderedKeys().length, 1);
  fixture.bucket.writes.length = 0;
  assert.equal((await postSnapshot(fixture, snapshot)).status, 200);
  await settleBackground();
  assert.deepEqual(fixture.bucket.writes, []);
});

test("a render for a superseded publication writes nothing", async () => {
  const fixture = createFixture();
  const first = await publishSnapshot(fixture, defaultEvents(), {
    prerender: false,
  });
  await publishSnapshot(fixture, defaultEvents().slice(1), {
    generation: 2,
    baseRevision: first.revision,
    prerender: false,
  });
  await prerenderRealtimeReset(fixture.environment, {
    eventNumber,
    revision: first.revision,
    publicationCursor: 0,
  });
  assert.deepEqual(fixture.bucket.renderedKeys(), []);
});

test("scheduled cleanup deletes rendered feeds that no active publication uses", async () => {
  const fixture = createFixture();
  const first = await publishSnapshot(fixture, defaultEvents());
  const [superseded] = fixture.bucket.renderedKeys();
  await publishSnapshot(fixture, defaultEvents().slice(1), {
    generation: 2,
    baseRevision: first.revision,
  });
  const active = fixture.bucket
    .renderedKeys()
    .find((key) => key !== superseded)!;
  const older = superseded!.replace("/v1/", "/v0/");
  fixture.bucket.objects.set(older, fixture.bucket.objects.get(superseded!)!);
  const sources = () =>
    [...fixture.bucket.objects.keys()].filter((key) =>
      key.startsWith("crawler-realtime/"),
    );
  const before = sources();
  assert.equal(before.length, 2);
  const cleanUp = (minutes: number) =>
    processPendingCrawlerSnapshotCleanup(
      fixture.database.binding,
      fixture.bucket.binding,
      Date.now() + minutes * 60_000,
    );
  // A request that overlaps the publication can still use the old object.
  assert.equal(await cleanUp(59), 0);
  assert.equal(fixture.bucket.renderedKeys().length, 3);
  assert.equal(await cleanUp(61), 2);
  assert.deepEqual(fixture.bucket.renderedKeys(), [active]);
  assert.deepEqual(sources(), before);
  assert.equal(await cleanUp(120), 0);
});

test("every path that does not send the rendered body closes it", async () => {
  // `fetchFeed` itself asserts that no R2 body stays open.
  const fixture = createFixture();
  await publishSnapshot(fixture, defaultEvents());
  const etag = (await fetchFeed(fixture, firstLaunch)).headers.get("ETag")!;
  const conditional = await fetchFeed(fixture, firstLaunch, {
    "If-None-Match": etag,
  });
  assert.equal(conditional.status, 304);
  await fetchFeed(fixture, firstLaunch, {}, "HEAD");

  // A row that the public schema refuses throws after the body was opened.
  appendStateEvent(fixture, {
    eventKey: "twitterapi:9:presence_present:v1:" + "9".repeat(64),
    wcID: 101,
    stateKind: "presence",
    stateValue: "present",
  });
  fixture.database.native.exec(
    "UPDATE social_posts SET author_handle = 'longer_than_fifteen_characters'",
  );
  const refused = await assertSameAsGeneralFeed(fixture, firstLaunch);
  assert.equal(refused.status, 500);
  assert.ok(
    fixture.bucket.reads.some((key) =>
      key.startsWith("crawler-realtime-rendered/"),
    ),
  );
});

test("a publication that activates during a read is served whole", async () => {
  const fixture = createFixture();
  const first = await publishSnapshot(fixture, defaultEvents());
  let next: Awaited<ReturnType<typeof publishSnapshot>> | undefined;
  fixture.bucket.beforeGet = async (key) => {
    if (!key.startsWith("crawler-realtime-rendered/")) return;
    fixture.bucket.beforeGet = undefined;
    next = await publishSnapshot(fixture, defaultEvents().slice(1), {
      generation: 2,
      baseRevision: first.revision,
    });
  };
  const response = await fetchFeed(fixture, firstLaunch);
  assert.equal(isStreamed(response), true);
  const page = JSON.parse(response.text) as RealtimePage;
  assert.equal(page.publicationRevision, next!.revision);
  assert.equal(page.updates.length, 2);
});

test("a request rebuilds at most one snapshot when publications keep moving", async () => {
  const fixture = createFixture();
  let current = await publishSnapshot(fixture, defaultEvents(), {
    prerender: false,
  });
  let publications = 1;
  fixture.bucket.beforeGet = async (key) => {
    if (!key.startsWith("crawler-realtime-rendered/") || publications >= 3) {
      return;
    }
    publications += 1;
    current = await publishSnapshot(
      fixture,
      defaultEvents().slice(publications - 1),
      {
        generation: publications,
        baseRevision: current.revision,
        prerender: false,
      },
    );
  };
  fixture.bucket.writes.length = 0;
  const response = await fetchFeed(fixture, firstLaunch);
  assert.equal(response.status, 200);
  assert.equal(
    (JSON.parse(response.text) as RealtimePage).publicationRevision,
    current.revision,
  );
  assert.equal(isStreamed(response), false);
  assert.equal(
    fixture.bucket.writes.filter((key) =>
      key.startsWith("crawler-realtime-rendered/"),
    ).length,
    1,
  );
});

test("a render that R2 refuses to store is still served", async () => {
  const fixture = createFixture();
  await publishSnapshot(fixture, defaultEvents(), { prerender: false });
  const expected = await fetchGeneralFeed(fixture, firstLaunch);
  const put = fixture.bucket.binding.put;
  fixture.bucket.binding.put = (async (key: string, ...rest: [Uint8Array]) => {
    if (key.startsWith("crawler-realtime-rendered/")) {
      throw new Error(
        "Reduce your concurrent request rate for the same object.",
      );
    }
    return put(key, ...rest);
  }) as typeof put;
  fixture.bucket.reads.length = 0;
  const served = await fetchFeed(fixture, firstLaunch);
  assert.equal(isStreamed(served), true);
  assert.equal(served.text, expected.text);
  assert.equal(snapshotReads(fixture.bucket.reads), 1);
  const head = await fetchFeed(fixture, firstLaunch, {}, "HEAD");
  assert.equal(head.status, 200);

  fixture.bucket.binding.put = put;
  const stored = await fetchFeed(fixture, firstLaunch);
  assert.equal(stored.headers.get("ETag"), served.headers.get("ETag"));
  assert.equal(fixture.bucket.renderedKeys().length, 1);
});

test("a reader that loses the write to another isolate streams the stored render", async () => {
  const fixture = createFixture();
  await publishSnapshot(fixture, defaultEvents(), { prerender: false });
  const expected = await fetchGeneralFeed(fixture, firstLaunch);
  const put = fixture.bucket.binding.put;
  fixture.bucket.binding.put = (async (key: string, ...rest: [Uint8Array]) => {
    await put(key, ...rest);
    throw new Error("Reduce your concurrent request rate for the same object.");
  }) as typeof put;
  fixture.bucket.reads.length = 0;
  const served = await fetchFeed(fixture, firstLaunch);
  assert.equal(isStreamed(served), true);
  assert.equal(served.text, expected.text);
  assert.equal(snapshotReads(fixture.bucket.reads), 1);
  // The first look for the render, and the read of the stored one.
  assert.equal(renderedWrites(fixture.bucket.reads), 2);
});

const renderedWrites = (keys: string[]) =>
  keys.filter((key) => key.startsWith("crawler-realtime-rendered/")).length;
const snapshotReads = (keys: string[]) =>
  keys.filter((key) => key.startsWith("crawler-realtime/")).length;

test("parallel first readers share one render", async () => {
  const fixture = createFixture();
  await publishSnapshot(fixture, defaultEvents(), { prerender: false });
  const expected = await fetchGeneralFeed(fixture, firstLaunch);
  fixture.bucket.reads.length = 0;
  fixture.bucket.writes.length = 0;
  const responses = await Promise.all(
    Array.from({ length: 10 }, () => openFeed(fixture, firstLaunch)),
  );
  for (const response of responses) {
    assert.equal(await response.text(), expected.text);
  }
  await settleBackground();
  assert.equal(snapshotReads(fixture.bucket.reads), 1);
  assert.equal(renderedWrites(fixture.bucket.writes), 1);
  assert.deepEqual(fixture.bucket.openBodies, []);
});

test("a render that hangs blocks the other readers only until its slot expires", async (context) => {
  const fixture = createFixture();
  await publishSnapshot(fixture, defaultEvents(), { prerender: false });
  const expected = await fetchGeneralFeed(fixture, firstLaunch);
  fixture.bucket.reads.length = 0;
  // Each read of the snapshot waits until the test resumes it.
  const resumes: Array<() => void> = [];
  let entered = () => {};
  const nextRender = () => new Promise<void>((resolve) => (entered = resolve));
  fixture.bucket.beforeGet = (key) => {
    if (!key.startsWith("crawler-realtime/")) return;
    entered();
    return new Promise<void>((resolve) => resumes.push(resolve));
  };
  // A failed assertion must not leave work that later tests wait for.
  context.after(() => {
    fixture.bucket.beforeGet = undefined;
    for (const resume of resumes) resume();
  });
  const rendering = nextRender();
  const hanging = openFeed(fixture, firstLaunch);
  await rendering;
  // Only the clock moves; the polling timers stay real.
  const now = Date.now();
  let offset = 0;
  context.mock.method(Date, "now", () => now + offset);
  let settled = 0;
  let polls = 0;
  const setTimer = globalThis.setTimeout;
  context.mock.method(globalThis, "setTimeout", ((
    callback: () => void,
    delay?: number,
  ) => {
    if (delay === 100) polls += 1;
    return setTimer(callback, delay);
  }) as typeof setTimeout);
  const pollsReach = async (count: number) => {
    // Bounded, because a waiter that gives up stops polling.
    for (let tries = 0; polls < count && tries < 400; tries += 1) {
      await new Promise((resolve) => setTimer(resolve, 5));
    }
    assert.ok(polls >= count, "the readers still wait");
  };
  const waiting = Array.from({ length: 4 }, async () => {
    const response = await openFeed(fixture, firstLaunch);
    settled += 1;
    return response.text();
  });
  await pollsReach(4);
  assert.equal(settled, 0);
  // One waiter takes the slot. The others wait longer than one slot for it.
  const takenOver = nextRender();
  offset = 8_001;
  await takenOver;
  await pollsReach(polls + 6);
  assert.equal(settled, 0);
  assert.equal(snapshotReads(fixture.bucket.reads), 2);
  resumes[1]!();
  for (const text of await Promise.all(waiting)) {
    assert.equal(text, expected.text);
  }
  // The first request can still finish after it lost the slot.
  resumes[0]!();
  assert.equal(await (await hanging).text(), expected.text);
  assert.equal(snapshotReads(fixture.bucket.reads), 2);
});

test("a failure of the streamed path is logged once, without bound values", async (context) => {
  const fixture = createFixture();
  await publishSnapshot(fixture, defaultEvents());
  const logged: unknown[][] = [];
  context.mock.method(console, "error", (...values: unknown[]) => {
    logged.push(values);
  });
  const get = fixture.bucket.binding.get;
  fixture.bucket.binding.get = (async (key: string) => {
    if (key.startsWith("crawler-realtime-rendered/")) {
      throw new Error("Failed query: SELECT 1\nparams: secret-value");
    }
    return get(key);
  }) as typeof get;
  const recovered = await fetchFeed(fixture, firstLaunch);
  assert.equal(recovered.status, 200);
  assert.deepEqual(logged, [
    [
      {
        event: "realtime_reset_fell_back",
        errorType: "Error",
        message: "Failed query: SELECT 1",
      },
    ],
  ]);

  // When the general handler fails too, only its own report remains.
  logged.length = 0;
  fixture.bucket.binding.get = get;
  appendStateEvent(fixture, {
    eventKey: "twitterapi:9:presence_present:v1:" + "9".repeat(64),
    wcID: 101,
    stateKind: "presence",
    stateValue: "present",
  });
  fixture.database.native.exec(
    "UPDATE social_posts SET author_handle = 'longer_than_fifteen_characters'",
  );
  assert.equal((await fetchFeed(fixture, firstLaunch)).status, 500);
  assert.deepEqual(
    logged.map(([line]) => (line as { event: string }).event),
    ["api_output_invalid"],
  );
});

test("a client that leaves and a source that fails release the R2 body", async () => {
  const fixture = createFixture();
  const events = Array.from({ length: 200 }, (_, index) =>
    artworkEvent(String(2_083_143_746_695_401_000n + BigInt(index)), [101]),
  );
  await publishSnapshot(fixture, events);
  const cancelled = await openFeed(fixture, firstLaunch);
  const reader = cancelled.body!.getReader();
  await reader.read();
  assert.equal(fixture.bucket.openBodies.length, 1);
  await reader.cancel();
  await settleBackground();
  assert.deepEqual(fixture.bucket.openBodies, []);

  // A source failure after the headers is an error, not shorter JSON.
  fixture.bucket.failBodyOf = (key) =>
    key.startsWith("crawler-realtime-rendered/");
  const broken = await openFeed(fixture, firstLaunch);
  assert.equal(broken.status, 200);
  await assert.rejects(broken.arrayBuffer(), /R2 body failed/);
  await settleBackground();
  assert.deepEqual(fixture.bucket.openBodies, []);
  fixture.bucket.failBodyOf = undefined;
  await assertSameAsGeneralFeed(fixture, firstLaunch);
});

test("the declared length of a streamed body is its length in bytes", async () => {
  const fixture = createFixture();
  await publishSnapshot(fixture, defaultEvents());
  await publishOverlay(fixture);
  for (const query of ["", firstLaunch, `${firstLaunch}&tagRevision=none`]) {
    const response = await fetchFeed(fixture, query);
    assert.equal(declaredLengths.at(-1), response.bytes.byteLength);
  }
});

test("repeated failures of the streamed path are reported once per interval", () => {
  const start = Date.now() + 86_400_000;
  assert.equal(shouldReportRealtimeResetFailure(start), true);
  assert.equal(shouldReportRealtimeResetFailure(start + 299_999), false);
  assert.equal(shouldReportRealtimeResetFailure(start + 300_000), true);
});

test("an append event that commits during publication moves the cursor and the feed follows", async () => {
  const fixture = createFixture();
  fixture.database.beforeNextBatch = () => {
    appendStateEvent(fixture, {
      eventKey: "twitterapi:6:presence_present:v1:" + "6".repeat(64),
      wcID: 101,
      stateKind: "presence",
      stateValue: "present",
    });
  };
  const snapshot = await publishSnapshot(fixture, defaultEvents());
  // Activation fenced the append at 1, and the render used that cursor.
  const response = await assertSameAsGeneralFeed(fixture, firstLaunch);
  const page = JSON.parse(response.text) as RealtimePage;
  assert.equal(page.publicationCursor, 1);
  assert.ok(page.updates.every((update) => update.cursor === 1));
  assert.deepEqual(fixture.bucket.renderedKeys(), [
    renderedSnapshotObjectKey({
      eventNumber,
      revision: snapshot.revision,
      publicationCursor: 1,
    }),
  ]);
});

test("an unavailable snapshot or overlay object degrades as the handler does", async () => {
  const fixture = createFixture();
  const snapshot = await publishSnapshot(fixture, defaultEvents(), {
    prerender: false,
  });
  const overlay = await publishOverlay(fixture);
  const snapshotKey = [...fixture.bucket.objects.keys()].find((key) =>
    key.startsWith("crawler-realtime/v1/"),
  )!;
  const stored = fixture.bucket.objects.get(snapshotKey)!;

  // Neither a rendered feed nor a readable snapshot: the handler's 503.
  fixture.bucket.objects.delete(snapshotKey);
  const unavailable = await assertSameAsGeneralFeed(fixture, firstLaunch);
  assert.equal(unavailable.status, 503);
  assert.match(unavailable.text, /crawler_snapshot_unavailable/);

  fixture.bucket.objects.set(snapshotKey, stored);
  const overlayKey = [...fixture.bucket.objects.keys()].find(
    (key) =>
      !key.startsWith("crawler-realtime") && key.includes(overlay.revision),
  )!;
  fixture.bucket.objects.delete(overlayKey);
  const withoutOverlay = await assertSameAsGeneralFeed(
    fixture,
    `${firstLaunch}&tagRevision=none`,
  );
  const page = JSON.parse(withoutOverlay.text) as RealtimePage;
  assert.equal(page.tagOverlayStatus, "unavailable");
  assert.equal(page.tagOverlay, undefined);
  assert.equal(page.publicationRevision, snapshot.revision);
  assert.equal(page.updates.length, 3);
  assert.equal(
    withoutOverlay.headers.get("Cache-Control"),
    "private, no-store",
  );
  assert.equal(withoutOverlay.headers.get("ETag"), null);
});

test("updates that share a cursor ascend by event key as the shipped client compares them", async () => {
  // Post IDs of different lengths: a locale collation sorts ":" before
  // digits, the client compares code units and has digits first.
  const fixture = createFixture();
  appendStateEvent(fixture, {
    eventKey: "twitterapi:990:presence_present:v1:" + "1".repeat(64),
    wcID: 101,
    stateKind: "presence",
    stateValue: "present",
  });
  appendStateEvent(fixture, {
    eventKey: "twitterapi:99:inventory_sold_out:v1:" + "2".repeat(64),
    wcID: 202,
    stateKind: "inventory",
    stateValue: "sold_out",
  });
  await publishSnapshot(fixture, [
    artworkEvent("99", [101]),
    artworkEvent("990", [202]),
    artworkEvent("9900", [303]),
  ]);
  for (const fetchPage of [fetchFeed, fetchGeneralFeed]) {
    const response = await fetchPage(fixture, firstLaunch);
    const page = JSON.parse(response.text) as RealtimePage;
    assert.deepEqual(
      page.updates.map((update) => update.eventKey.split(":").slice(0, 3)),
      [
        ["snapshot", "108", "9900"],
        ["snapshot", "108", "990"],
        ["snapshot", "108", "99"],
        ["twitterapi", "990", "presence_present"],
        ["twitterapi", "99", "inventory_sold_out"],
      ],
    );
    assertShippedClientAccepts(page, {
      afterCursor: 0,
      publicationRevision: "none",
      publicationGeneration: 0,
    });
  }
  await assertSameAsGeneralFeed(fixture, firstLaunch);
});

test("append-log state that sorts between or before snapshot events keeps the order", async () => {
  // Keys before every snapshot key join the front of the rendered run.
  const before = createFixture();
  appendStateEvent(before, {
    eventKey: "realtime:1:presence_present",
    wcID: 101,
    stateKind: "presence",
    stateValue: "present",
  });
  await publishSnapshot(before, defaultEvents());
  const front = await assertSameAsGeneralFeed(before, firstLaunch);
  assert.equal(isStreamed(front), true);
  assert.equal(
    (JSON.parse(front.text) as RealtimePage).updates[0]!.eventKey,
    "realtime:1:presence_present",
  );

  // A key between snapshot keys needs a merge; the handler does it.
  const between = createFixture();
  appendStateEvent(between, {
    eventKey: "snapshot:108:2085000000000000000:presence:v1",
    wcID: 101,
    stateKind: "presence",
    stateValue: "present",
  });
  await publishSnapshot(between, defaultEvents());
  const merged = await assertSameAsGeneralFeed(between, firstLaunch);
  assert.equal(isStreamed(merged), false);
  const page = JSON.parse(merged.text) as RealtimePage;
  assert.equal(page.updates[1]!.stateKind, "presence");
  assertShippedClientAccepts(page, {
    afterCursor: 0,
    publicationRevision: "none",
    publicationGeneration: 0,
  });
});

test("the shipped client converges on the streamed feed across publications", async () => {
  const fixture = createFixture();
  const first = await publishSnapshot(fixture, defaultEvents());
  const client = new ShippedClient(fixture);
  const reference = new ShippedClient(fixture, fetchGeneralFeed);
  await client.refresh();
  await reference.refresh();
  assert.equal(client.requests, 1, "a first launch is one request");
  assert.deepEqual(client.heads, reference.heads);
  assert.deepEqual([...client.heads.keys()].sort(), [
    "101:shinagaki",
    "202:shinagaki",
    "303:attendance",
    "303:cover",
  ]);

  // New live state arrives as an incremental page.
  appendStateEvent(fixture, {
    eventKey: "twitterapi:7:inventory_sold_out:v1:" + "7".repeat(64),
    wcID: 101,
    stateKind: "inventory",
    stateValue: "sold_out",
  });
  await client.refresh();
  await reference.refresh();
  assert.equal(
    client.heads.get("101:inventory"),
    reference.heads.get("101:inventory"),
  );
  assert.equal(client.publicationRevision, first.revision);

  // The next publication drops one artwork target and keeps live state.
  await publishSnapshot(
    fixture,
    [artworkEvent("2083143746695401565", [101]), defaultEvents()[2]!],
    { generation: 2, baseRevision: first.revision },
  );
  appendStateEvent(fixture, {
    eventKey: "twitterapi:8:presence_closed:v1:" + "8".repeat(64),
    wcID: 303,
    stateKind: "presence",
    stateValue: "closed",
  });
  await client.refresh();
  await reference.refresh();
  assert.deepEqual(client.heads, reference.heads);
  assert.deepEqual([...client.heads.keys()].sort(), [
    "101:inventory",
    "101:shinagaki",
    "303:cover",
    "303:presence",
  ]);
  assert.equal(client.publicationGeneration, 2);
  assert.equal(client.cursor, reference.cursor);

  // A caught-up client asks for an incremental page and gets nothing new.
  const requests = client.requests;
  await client.refresh();
  assert.equal(client.requests, requests + 1);
  assert.deepEqual(client.heads, reference.heads);
});

test("snapshot events are split from stored JSON without parsing the snapshot", () => {
  const events = [
    {
      eventKey: 'a"}]',
      text: 'quote " brace } bracket ] slash \\',
      n: [1, [2]],
    },
    { eventKey: "b", nested: { events: [{ eventKey: "not top level" }] } },
    { eventKey: "c", text: "末尾のバックスラッシュ\\" },
  ];
  const stored = new TextEncoder().encode(
    JSON.stringify({
      catalogPayloadSHA256: "events",
      eventNumber: 108,
      events,
      generation: 1,
      observedAt: '"events":[{',
      source: "cominavi-collector",
    }),
  );
  assert.deepEqual(
    [...snapshotEventSlices(stored)].map(decodeSnapshotEventSlice),
    events,
  );
  const empty = new TextEncoder().encode('{"events":[],"generation":1}');
  assert.deepEqual([...snapshotEventSlices(empty)], []);
  // A stored object that ends inside the events array is refused.
  const eventsEnd = new TextDecoder().decode(stored).indexOf(',"generation"');
  assert.throws(
    () => [...snapshotEventSlices(stored.subarray(0, eventsEnd - 3))],
    /not complete JSON/,
  );
});

test("rendering refuses events that are not in ascending event key order", async () => {
  const serialize = (event: { eventKey: string }) =>
    JSON.stringify({ eventKey: event.eventKey });
  const ordered = [artworkEvent("990", [101]), artworkEvent("99", [202])];
  const rendered = await renderSnapshotUpdates(ordered, 7, serialize, 8);
  assert.equal(
    new TextDecoder().decode(rendered.bytes),
    '{"eventKey":"snapshot:108:990:shinagaki:v1"},{"eventKey":"snapshot:108:99:shinagaki:v1"}',
  );
  assert.equal(rendered.updateCount, 2);
  assert.equal(rendered.firstEventKey, ordered[0]!.eventKey);
  assert.equal(rendered.lastEventKey, ordered[1]!.eventKey);
  await assert.rejects(
    renderSnapshotUpdates([...ordered].reverse(), 7, serialize),
    /ascending event key order/,
  );
  await assert.rejects(
    renderSnapshotUpdates([ordered[0]!, ordered[0]!], 7, serialize),
    /ascending event key order/,
  );
});
