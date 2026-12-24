import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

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
  // The route renders the reset feed after it published.
  await settleBackground();
  assert.equal(fixture.bucket.renderedKeys().length, 1);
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
