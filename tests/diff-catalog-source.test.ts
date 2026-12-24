import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  diffCatalogSources,
  parseCatalogDiffArguments,
} from "../tools/diff-catalog-source";
import { createCatalogMainFixture } from "./catalog-source-fixture";

interface FixtureCircle {
  id: number;
  wcID: number;
  day?: number;
  blockID?: number;
  spaceNo?: number;
  spaceNoSub?: number;
  name?: string;
  kana?: string;
  updateID?: number | null;
  description?: string | null;
  url?: string | null;
  twitterURL?: string | null;
  pixivURL?: string | null;
  mailAddr?: string;
}

// The tables and columns of a Circle.ms main database that the tool reads.
function writeSource(
  path: string,
  comiketNo: number | null,
  circles: FixtureCircle[],
): void {
  const database = new DatabaseSync(path);
  database.exec(`
    CREATE TABLE ComiketInfoWC (comiketNo INTEGER, comiketName TEXT,
      cutSizeW INTEGER, cutSizeH INTEGER, cutOriginX INTEGER, cutOriginY INTEGER,
      cutOffsetX INTEGER, cutOffsetY INTEGER, map2SizeW INTEGER,
      map2SizeH INTEGER, map2OriginX INTEGER, map2OriginY INTEGER);
    CREATE TABLE ComiketBlockWC (comiketNo INTEGER, id INTEGER, name TEXT, areaId INTEGER);
    CREATE TABLE ComiketDateWC (id INTEGER, year INTEGER, month INTEGER,
      day INTEGER, weekday INTEGER);
    CREATE TABLE ComiketMapWC (id INTEGER, name TEXT, filename TEXT,
      x2 INTEGER, y2 INTEGER, w2 INTEGER, h2 INTEGER, rotate INTEGER);
    CREATE TABLE ComiketAreaWC (id INTEGER, mapId INTEGER, name TEXT,
      simpleName TEXT, x2 INTEGER, y2 INTEGER, w2 INTEGER, h2 INTEGER);
    CREATE TABLE ComiketFloorWC (id INTEGER, name TEXT, day INTEGER,
      mapId INTEGER);
    CREATE TABLE ComiketMappingWC (day INTEGER, blockId INTEGER,
      mapId INTEGER, areaId INTEGER, floorId INTEGER);
    CREATE TABLE ComiketGenreWC (id INTEGER, name TEXT, code INTEGER,
      day INTEGER);
    CREATE TABLE ComiketLayoutWC (blockId INTEGER, spaceNo INTEGER,
      xpos2 INTEGER, ypos2 INTEGER, layout INTEGER, mapId INTEGER,
      hallId INTEGER);
    CREATE TABLE ComiketCircleWC (comiketNo INTEGER, id INTEGER, day INTEGER,
      blockId INTEGER, spaceNo INTEGER, spaceNoSub INTEGER, genreId INTEGER,
      circleName TEXT, penName TEXT, bookName TEXT, url TEXT, mailAddr TEXT,
      description TEXT, circleKana TEXT, updateId INTEGER);
    CREATE TABLE ComiketCircleExtend (comiketNo INTEGER, id INTEGER,
      WCId INTEGER, twitterURL TEXT, pixivURL TEXT);
    INSERT INTO ComiketBlockWC VALUES (109, 1, 'ア', 1), (109, 2, 'イ', 1),
      (109, 3, 'ア', 2);
  `);
  if (comiketNo !== null) {
    database
      .prepare(
        "INSERT INTO ComiketInfoWC VALUES (?, 'Fixture', 180, 256, 0, 0, 0, 0, 40, 40, 0, 0)",
      )
      .run(comiketNo);
  }
  const circle = database.prepare(
    "INSERT INTO ComiketCircleWC VALUES (?, ?, ?, ?, ?, ?, 100, ?, 'pen', '', ?, ?, ?, ?, ?)",
  );
  const extension = database.prepare(
    "INSERT INTO ComiketCircleExtend VALUES (?, ?, ?, ?, ?)",
  );
  for (const row of circles) {
    circle.run(
      comiketNo ?? 0,
      row.id,
      row.day ?? 1,
      row.blockID ?? 1,
      row.spaceNo ?? 1,
      row.spaceNoSub ?? 0,
      row.name ?? `circle ${row.wcID}`,
      row.url ?? "",
      row.mailAddr ?? "",
      row.description ?? "",
      row.kana ?? "",
      row.updateID === undefined ? row.wcID : row.updateID,
    );
    extension.run(
      comiketNo ?? 0,
      row.id,
      row.wcID,
      row.twitterURL ?? "",
      row.pixivURL ?? "",
    );
  }
  database.close();
}

async function withSources<T>(
  oldCircles: FixtureCircle[],
  newCircles: FixtureCircle[],
  body: (oldPath: string, newPath: string) => Promise<T>,
  comikets: { old: number | null; new: number | null } = { old: 109, new: 109 },
): Promise<T> {
  const directory = mkdtempSync(join(tmpdir(), "cominavi-catalog-diff-test-"));
  try {
    const oldPath = join(directory, "old.sqlite");
    const newPath = join(directory, "new.sqlite");
    writeSource(oldPath, comikets.old, oldCircles);
    writeSource(newPath, comikets.new, newCircles);
    return await body(oldPath, newPath);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("two equal sources have no difference", async () => {
  const circles = [
    { id: 1, wcID: 11, twitterURL: "https://twitter.com/one" },
    { id: 2, wcID: 12, description: "新刊あります" },
  ];
  const diff = await withSources(circles, circles, diffCatalogSources);
  assert.deepEqual(diff.circles, {
    added: 0,
    removed: 0,
    changed: 0,
    unchanged: 2,
  });
  assert.equal(
    Object.values(diff.changedFields).every((n) => n === 0),
    true,
  );
  assert.equal(diff.old.sha256, diff.new.sha256);
  assert.equal(diff.old.withXURL, 1);
  assert.equal(diff.old.withDescription, 1);
  assert.equal(diff.sameComiket, true);
  assert.equal(diff.nothingDiffers, true);
  // The result always says what it did not look at.
  assert.deepEqual(diff.images, { compared: false });
  assert.match(diff.notCompared[0]!, /image database/);
});

test("a changed reading of a circle name is a change", async () => {
  const diff = await withSources(
    [{ id: 1, wcID: 11, kana: "フルイ" }],
    [{ id: 1, wcID: 11, kana: "アタラシイ" }],
    diffCatalogSources,
  );
  assert.equal(diff.changedFields.kana, 1);
  assert.equal(diff.circles.changed, 1);
  assert.equal(diff.nothingDiffers, false);
});

test("a move between two blocks with the same name is a change", async () => {
  const diff = await withSources(
    [{ id: 1, wcID: 11, blockID: 1, spaceNo: 5 }],
    // Block 3 is also named ア, in another area.
    [{ id: 1, wcID: 11, blockID: 3, spaceNo: 5 }],
    diffCatalogSources,
  );
  assert.equal(diff.changedFields.space, 0);
  assert.equal(diff.changedFields.blockID, 1);
  assert.deepEqual(diff.samples.changed.blockID, [
    { wcID: 11, name: "circle 11", old: "1", new: "3" },
  ]);
  assert.equal(diff.nothingDiffers, false);
});

test("a changed update number of a circle is a change", async () => {
  const diff = await withSources(
    [
      { id: 1, wcID: 11, updateID: 4 },
      // The derived catalog shows a missing number as the WCID.
      { id: 2, wcID: 12, updateID: null },
    ],
    [
      { id: 1, wcID: 11, updateID: 5 },
      { id: 2, wcID: 12, updateID: 12 },
    ],
    diffCatalogSources,
  );
  assert.equal(diff.changedFields.updateID, 1);
  assert.equal(diff.circles.changed, 1);
  assert.equal(diff.nothingDiffers, false);
});

test("a change outside the circles is reported for its table", async () => {
  const directory = mkdtempSync(join(tmpdir(), "cominavi-catalog-diff-test-"));
  try {
    const oldPath = join(directory, "old.sqlite");
    createCatalogMainFixture(oldPath);
    const same = await diffCatalogSources(oldPath, oldPath);
    assert.equal(same.nothingDiffers, true);
    for (const table of Object.values(same.otherTables)) {
      assert.equal(table.differentRows, 0);
    }
    assert.deepEqual(same.otherTables.genres, {
      old: 2,
      new: 2,
      differentRows: 0,
    });
    const changes: Record<string, string> = {
      info: "UPDATE ComiketInfoWC SET map2OriginX = 99",
      layouts: "UPDATE ComiketLayoutWC SET xpos2 = xpos2 + 1",
      mappings: "UPDATE ComiketMappingWC SET floorId = 2",
      genres: "UPDATE ComiketGenreWC SET name = 'Renamed' WHERE id = 1",
      maps: "UPDATE ComiketMapWC SET filename = 'east-2.png'",
      areas: "UPDATE ComiketAreaWC SET w2 = 501",
      blocks: "UPDATE ComiketBlockWC SET areaId = 2",
      floors: "UPDATE ComiketFloorWC SET name = 'East, day 1'",
      dates: "INSERT INTO ComiketDateWC VALUES (108, 2, 2026, 8, 16, 1)",
    };
    for (const [table, change] of Object.entries(changes)) {
      const newPath = join(directory, `${table}.sqlite`);
      copyFileSync(oldPath, newPath);
      const database = new DatabaseSync(newPath);
      database.exec(change);
      database.close();
      const diff = await diffCatalogSources(oldPath, newPath);
      assert.equal(diff.circles.changed, 0, table);
      // No circle field shows these changes (a renamed block shows as a
      // space), so only the table count can.
      assert.equal(diff.nothingDiffers, false, table);
      for (const [name, result] of Object.entries(diff.otherTables)) {
        assert.equal(result.differentRows > 0, name === table, name);
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the image databases are compared by their bytes when both are given", async () => {
  const directory = mkdtempSync(join(tmpdir(), "cominavi-catalog-diff-test-"));
  try {
    const main = join(directory, "main.sqlite");
    createCatalogMainFixture(main);
    const [first, copy, other] = ["a", "b", "c"].map((name) =>
      join(directory, `${name}.image`),
    ) as [string, string, string];
    writeFileSync(first, "cuts");
    writeFileSync(copy, "cuts");
    writeFileSync(other, "new cuts");
    const same = await diffCatalogSources(main, main, 0, {
      oldPath: first,
      newPath: copy,
    });
    assert.equal(same.images.compared && same.images.same, true);
    assert.equal(same.nothingDiffers, true);
    assert.equal(
      same.notCompared.some((line) => /image database/.test(line)),
      false,
    );
    const different = await diffCatalogSources(main, main, 0, {
      oldPath: first,
      newPath: other,
    });
    assert.equal(different.images.compared && different.images.same, false);
    assert.equal(different.nothingDiffers, false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("circles are matched by WCID, not by the catalog-local ID", async () => {
  const diff = await withSources(
    [
      { id: 1, wcID: 11 },
      { id: 2, wcID: 12, twitterURL: "https://x.com/gone" },
    ],
    [
      // The same circle under another local ID is not a change.
      { id: 7, wcID: 11 },
      { id: 8, wcID: 13, twitterURL: "https://x.com/arrived" },
    ],
    diffCatalogSources,
  );
  assert.deepEqual(diff.circles, {
    added: 1,
    removed: 1,
    changed: 0,
    unchanged: 1,
  });
  assert.deepEqual(
    diff.samples.added.map((circle) => circle.wcID),
    [13],
  );
  assert.deepEqual(
    diff.samples.removed.map((circle) => circle.wcID),
    [12],
  );
  assert.equal(diff.xURL.ofAddedCircles, 1);
  assert.equal(diff.xURL.ofRemovedCircles, 1);
  // A circle that is only in one file is not a gained or lost link.
  assert.equal(diff.xURL.gained + diff.xURL.lost + diff.xURL.replaced, 0);
});

test("each changed field is counted, with the old and the new value", async () => {
  const diff = await withSources(
    [
      { id: 1, wcID: 11, twitterURL: "" },
      { id: 2, wcID: 12, twitterURL: "https://twitter.com/old_name" },
      { id: 3, wcID: 13, twitterURL: "https://twitter.com/leaves" },
      { id: 4, wcID: 14, day: 1, blockID: 1, spaceNo: 5, spaceNoSub: 0 },
      { id: 5, wcID: 15, description: "old words" },
      { id: 6, wcID: 16, description: "" },
    ],
    [
      { id: 1, wcID: 11, twitterURL: "https://x.com/starts" },
      { id: 2, wcID: 12, twitterURL: "https://x.com/new_name" },
      { id: 3, wcID: 13, twitterURL: "" },
      { id: 4, wcID: 14, day: 2, blockID: 2, spaceNo: 5, spaceNoSub: 1 },
      { id: 5, wcID: 15, description: "new words" },
      // Only white space differs: a reader sees no change.
      { id: 6, wcID: 16, description: "  " },
    ],
    diffCatalogSources,
  );
  assert.deepEqual(diff.circles, {
    added: 0,
    removed: 0,
    changed: 5,
    unchanged: 1,
  });
  assert.deepEqual(diff.xURL, {
    gained: 1,
    lost: 1,
    replaced: 1,
    ofAddedCircles: 0,
    ofRemovedCircles: 0,
  });
  assert.equal(diff.changedFields.xURL, 3);
  assert.equal(diff.changedFields.day, 1);
  assert.equal(diff.changedFields.space, 1);
  assert.equal(diff.changedFields.description, 1);
  assert.deepEqual(diff.samples.changed.space, [
    { wcID: 14, name: "circle 14", old: "ア05a", new: "イ05b" },
  ]);
  assert.deepEqual(diff.samples.changed.description, [
    { wcID: 15, name: "circle 15", old: "old words", new: "new words" },
  ]);
});

test("links are compared as the importer publishes them", async () => {
  const diff = await withSources(
    [
      { id: 1, wcID: 11, twitterURL: "https://twitter.com/same" },
      { id: 2, wcID: 12, url: "" },
    ],
    [
      // The importer writes both hosts as one X link, so this is no change.
      { id: 1, wcID: 11, twitterURL: "https://x.com/same" },
      // An X link in the website field becomes the X link of the circle.
      { id: 2, wcID: 12, url: "https://x.com/from_website" },
    ],
    diffCatalogSources,
  );
  assert.equal(diff.changedFields.xURL, 1);
  assert.equal(diff.xURL.gained, 1);
  assert.equal(diff.changedFields.websiteURL, 0);
  assert.equal(diff.new.withXURL, 2);
});

test("the sample limit bounds the samples and not the counts", async () => {
  const circle = (wcID: number, description: string) => ({
    id: wcID,
    wcID,
    description,
  });
  const diff = await withSources(
    [circle(1, "a"), circle(2, "a"), circle(3, "a")],
    [circle(1, "b"), circle(2, "b"), circle(3, "b")],
    (oldPath, newPath) => diffCatalogSources(oldPath, newPath, 2),
  );
  assert.equal(diff.changedFields.description, 3);
  assert.equal(diff.samples.changed.description.length, 2);
});

test("an e-mail address never reaches the result", async () => {
  const diff = await withSources(
    [{ id: 1, wcID: 11, mailAddr: "old@example.org" }],
    [{ id: 1, wcID: 11, mailAddr: "new@example.org" }],
    diffCatalogSources,
  );
  assert.equal(diff.circles.changed, 0);
  assert.equal(JSON.stringify(diff).includes("example.org"), false);
});

test("files of two Comikets are reported as such", async () => {
  const diff = await withSources(
    [{ id: 1, wcID: 11 }],
    [{ id: 1, wcID: 11 }],
    diffCatalogSources,
    { old: 108, new: 109 },
  );
  assert.equal(diff.sameComiket, false);
  assert.equal(diff.old.comiketNo, 108);
  assert.equal(diff.new.comiketNo, 109);
});

test("a file with no Comiket or a repeated WCID is refused", async () => {
  await assert.rejects(
    withSources([], [], diffCatalogSources, { old: null, new: 109 }),
    /old file must contain exactly one Comiket/,
  );
  await assert.rejects(
    withSources(
      [{ id: 1, wcID: 11 }],
      [
        { id: 1, wcID: 11 },
        { id: 2, wcID: 11 },
      ],
      diffCatalogSources,
    ),
    /new file has WCID 11 twice/,
  );
});

test("the command needs both files and a usable sample count", () => {
  assert.deepEqual(
    parseCatalogDiffArguments(["--", "--old", "a", "--new", "b"]),
    { oldPath: "a", newPath: "b", sampleLimit: 20 },
  );
  assert.equal(
    parseCatalogDiffArguments(["--new", "b", "--old", "a", "--samples", "0"])
      .sampleLimit,
    0,
  );
  assert.deepEqual(
    parseCatalogDiffArguments([
      "--old",
      "a",
      "--new",
      "b",
      "--old-image",
      "c",
      "--new-image",
      "d",
    ]).images,
    { oldPath: "c", newPath: "d" },
  );
  // One image file alone compares nothing.
  assert.throws(
    () =>
      parseCatalogDiffArguments([
        "--old",
        "a",
        "--new",
        "b",
        "--new-image",
        "d",
      ]),
    /Usage/,
  );
  assert.throws(() => parseCatalogDiffArguments(["--old", "a"]), /Usage/);
  assert.throws(
    () => parseCatalogDiffArguments(["--old", "a", "--old", "b", "--new", "c"]),
    /Usage/,
  );
  assert.throws(
    () =>
      parseCatalogDiffArguments(["--old", "a", "--new", "b", "--publish", "x"]),
    /Usage/,
  );
  assert.throws(
    () =>
      parseCatalogDiffArguments([
        "--old",
        "a",
        "--new",
        "b",
        "--samples",
        "-1",
      ]),
    /--samples/,
  );
});
