import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { publishCrawlerRealtimeSnapshotResponse } from "../src/api/routers/crawler-snapshots";
import {
  calculateCrawlerSnapshotRevision,
  canonicalCrawlerSnapshotBytes,
  canonicalCrawlerSnapshotJSON,
  canonicalCrawlerSnapshotSemanticJSON,
  maximumCrawlerSnapshotPublicationBytes,
} from "../src/lib/server/crawler-snapshots";
import {
  artworkEvent,
  assertSameAsGeneralFeed,
  createFixture,
  defaultEvents,
  postSnapshotBody,
  settleBackground,
  snapshotOf,
  type RealtimePage,
} from "./realtime-reset-fixture";

const key = (suffix: string) => `snapshot:c108:route-fixture:${suffix}`;

test("the publication route returns the documented result for a first and a repeated request", async () => {
  const fixture = createFixture();
  const snapshot = await snapshotOf(defaultEvents());
  const body = JSON.stringify({ baseRevision: "none", snapshot });

  const accepted = await postSnapshotBody(fixture, body, key("g1"));
  assert.equal(accepted.status, 202);
  assert.equal(accepted.headers.get("Content-Type"), "application/json");
  assert.equal(accepted.headers.get("Cache-Control"), "private, no-store");
  const result = JSON.parse(await accepted.text()) as Record<string, unknown>;
  // The keys and their order are those of the operation's output schema.
  assert.deepEqual(Object.keys(result), [
    "eventNumber",
    "revision",
    "generation",
    "publicationCursor",
    "active",
    "publishedAt",
    "duplicate",
  ]);
  assert.deepEqual(
    { ...result, publishedAt: null },
    {
      eventNumber: 108,
      revision: snapshot.revision,
      generation: 1,
      publicationCursor: 0,
      active: true,
      publishedAt: null,
      duplicate: false,
    },
  );
  assert.match(String(result.publishedAt), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);

  // The route renders the reset feed after it published.
  await settleBackground();
  assert.equal(fixture.bucket.renderedKeys().length, 1);

  const replayed = await postSnapshotBody(fixture, body, key("g1"));
  assert.equal(replayed.status, 200);
  assert.deepEqual(await replayed.json(), { ...result, duplicate: true });

  const page = JSON.parse(
    (
      await assertSameAsGeneralFeed(
        fixture,
        "?afterCursor=0&publicationRevision=none",
      )
    ).text,
  ) as RealtimePage;
  assert.equal(page.publicationRevision, snapshot.revision);
  assert.equal(page.updates.length, 3);
});

test("a stored object that cannot be verified gives 503 and one log line", async (context) => {
  const fixture = createFixture();
  const snapshot = await snapshotOf(defaultEvents());
  const { put } = fixture.bucket.binding;
  fixture.bucket.binding.put = ((
    name: string,
    value: Uint8Array,
    ...rest: [R2PutOptions]
  ) => put(name, value.subarray(0, 100), ...rest)) as typeof put;
  const logged: unknown[] = [];
  context.mock.method(console, "warn", (value: unknown) => logged.push(value));
  const response = await postSnapshotBody(
    fixture,
    JSON.stringify({ baseRevision: "none", snapshot }),
    key("truncated"),
  );
  assert.equal(response.status, 503);
  const { error } = await response.json<{ error: string }>();
  assert.deepEqual(logged, [
    {
      event: "api_upstream_error",
      procedure: "internal.crawler.realtimeSnapshots.publish",
      status: 503,
      code: error,
    },
  ]);
});

test("the raw body is free before the snapshot is stored", async () => {
  setFlagsFromString("--expose-gc");
  const collectGarbage = runInNewContext("gc") as () => void;
  const fixture = createFixture();
  const snapshot = await snapshotOf(defaultEvents());
  const authenticated = {
    idempotencyKey: key("released"),
    payloadSHA256: "a".repeat(64),
    rawBody: new TextEncoder().encode(
      JSON.stringify({ baseRevision: "none", snapshot }),
    ),
  };
  const rawBody = new WeakRef(authenticated.rawBody);
  let released: boolean | undefined;
  fixture.bucket.beforeGet = async () => {
    // A WeakRef holds its target until the current job ends.
    await new Promise((resolve) => setTimeout(resolve, 0));
    collectGarbage();
    released ??= rawBody.deref() === undefined;
  };
  const response = await publishCrawlerRealtimeSnapshotResponse(
    { env: fixture.environment, waitUntil: () => undefined },
    authenticated,
  );
  assert.equal(response.status, 202);
  assert.equal(released, true);
});

test("the publication route refuses what the snapshot validation refuses", async () => {
  const fixture = createFixture();
  const snapshot = await snapshotOf(defaultEvents());
  const cases: Array<[string, string, number, string]> = [
    ["not JSON", "{", 400, "invalid_crawler_snapshot"],
    [
      "an unknown envelope member",
      JSON.stringify({ baseRevision: "none", snapshot, extra: 1 }),
      400,
      "invalid_crawler_snapshot",
    ],
    [
      "an unknown snapshot member",
      JSON.stringify({ baseRevision: "none", snapshot: { ...snapshot, x: 1 } }),
      400,
      "invalid_crawler_snapshot",
    ],
    // Members of one event that the operation's input schema refuses.
    ...(
      [
        ["an event without a circle", { circles: [] }],
        ["an event that notifies", { notifiable: true }],
        [
          "an event of a state the snapshot does not own",
          { stateKind: "inventory" },
        ],
        ["an event key with a space", { eventKey: "snapshot 108 1 shinagaki" }],
      ] as Array<[string, Record<string, unknown>]>
    ).map(([name, change]): [string, string, number, string] => [
      name,
      JSON.stringify({
        baseRevision: "none",
        snapshot: {
          ...snapshot,
          events: [
            { ...snapshot.events[0], ...change },
            ...snapshot.events.slice(1),
          ],
        },
      }),
      400,
      "invalid_crawler_snapshot",
    ]),
    [
      "a member of the event's author that is not a string",
      JSON.stringify({
        baseRevision: "none",
        snapshot: {
          ...snapshot,
          events: [
            {
              ...snapshot.events[0],
              post: {
                ...snapshot.events[0]!.post,
                author: { handle: "circle", name: 7 },
              },
            },
            ...snapshot.events.slice(1),
          ],
        },
      }),
      400,
      "invalid_crawler_snapshot",
    ],
    [
      "a revision that is not the digest of the content",
      JSON.stringify({
        baseRevision: "none",
        snapshot: { ...snapshot, generation: 2 },
      }),
      400,
      "invalid_crawler_snapshot",
    ],
    [
      "a base revision that is not the active one",
      JSON.stringify({ baseRevision: "b".repeat(64), snapshot }),
      409,
      "crawler_snapshot_revision_conflict",
    ],
  ];
  for (const [name, body, status, code] of cases) {
    const response = await postSnapshotBody(
      fixture,
      body,
      key(`invalid-${cases.findIndex((item) => item[0] === name)}`),
    );
    assert.equal(response.status, status, name);
    const error = await response.json<{ error: string; message: string }>();
    assert.equal(error.error, code, name);
    assert.equal(typeof error.message, "string");
  }
  assert.equal(fixture.bucket.objects.size, 0);
  assert.equal(
    fixture.database.native
      .prepare("SELECT count(*) AS count FROM crawler_snapshot_heads")
      .get()!.count,
    0,
  );
});

test("a publication body above the bound is refused", async () => {
  const response = await postSnapshotBody(
    createFixture(),
    " ".repeat(maximumCrawlerSnapshotPublicationBytes + 1),
    key("too-large"),
  );
  assert.equal(response.status, 413);
});

test("the canonical bytes are written in pieces and equal the canonical JSON", async () => {
  const snapshots = [
    await snapshotOf([]),
    await snapshotOf(defaultEvents()),
    await snapshotOf([
      artworkEvent("2083143746695401565", [101], {
        // Longer than the first buffer, with characters of 1 to 4 bytes.
        evidence: {
          text: `a"\\\n${"é品🔥".repeat(2_000)}`,
          a: { z: 1, b: [] },
        },
      }),
      ...defaultEvents().slice(1),
    ]),
  ];
  for (const snapshot of snapshots) {
    const expected = canonicalCrawlerSnapshotJSON(snapshot);
    const length = Buffer.byteLength(expected);
    for (const capacity of [undefined, 1, length, length + 5]) {
      const bytes = canonicalCrawlerSnapshotBytes(snapshot, capacity);
      assert.equal(new TextDecoder().decode(bytes), expected);
    }
    assert.equal(
      await calculateCrawlerSnapshotRevision(snapshot),
      createHash("sha256")
        .update(canonicalCrawlerSnapshotSemanticJSON(snapshot))
        .digest("hex"),
    );
  }
});
