import assert from "node:assert/strict";
import test from "node:test";

import {
  decodeSnapshotEventSlice,
  renderSnapshotUpdates,
  renderedSnapshotObjectKey,
  snapshotEventSlices,
} from "../src/lib/server/realtime-snapshot-render";
import { canonicalTagOverlayJSON } from "../src/lib/server/tag-overlays";
import {
  appendStateEvent,
  artworkEvent,
  assertSameAsGeneralFeed,
  attendanceEvent,
  assertShippedClientAccepts,
  createFixture,
  defaultEvents,
  eventNumber,
  fetchFeed,
  fetchGeneralFeed,
  isStreamed,
  publishOverlay,
  publishSnapshot,
  ShippedClient,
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
  const invalidated = await fetchFeed(
    fixture,
    `${firstLaunch}&tagRevision=${"e".repeat(64)}`,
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
  // `rendererVersion` in realtime-snapshot-render.ts and then update both
  // literals, so that objects from older code are rendered again.
  const fixture = createFixture();
  const snapshot = await publishSnapshot(fixture, [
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
  // Publication rendered for cursor 0; activation fenced the append at 1.
  const response = await assertSameAsGeneralFeed(fixture, firstLaunch);
  const page = JSON.parse(response.text) as RealtimePage;
  assert.equal(page.publicationCursor, 1);
  assert.ok(page.updates.every((update) => update.cursor === 1));
  assert.ok(
    fixture.bucket.renderedKeys().includes(
      renderedSnapshotObjectKey({
        eventNumber,
        revision: snapshot.revision,
        publicationCursor: 1,
      }),
    ),
  );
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
  assert.equal(withoutOverlay.headers.get("Cache-Control"), "private, no-store");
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
  assert.deepEqual(
    [...client.heads.keys()].sort(),
    ["101:shinagaki", "202:shinagaki", "303:attendance", "303:cover"],
  );

  // New live state arrives as an incremental page.
  appendStateEvent(fixture, {
    eventKey: "twitterapi:7:inventory_sold_out:v1:" + "7".repeat(64),
    wcID: 101,
    stateKind: "inventory",
    stateValue: "sold_out",
  });
  await client.refresh();
  await reference.refresh();
  assert.equal(client.heads.get("101:inventory"), reference.heads.get("101:inventory"));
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
  assert.deepEqual(
    [...client.heads.keys()].sort(),
    ["101:inventory", "101:shinagaki", "303:cover", "303:presence"],
  );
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
    { eventKey: 'a"}]', text: "quote \" brace } bracket ] slash \\", n: [1, [2]] },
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
