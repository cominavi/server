import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { sanitizeCatalogLinks } from "./catalog-import";

/**
 * What a catalog publication would change for a user, found before the
 * publication: the difference between two Circle.ms main databases (or two
 * derived ComiNavi catalogs, which have views with the same names). It reads
 * both files and writes nothing.
 *
 * A circle is its WCID, the identity that plans, favourites and the crawler
 * use. Links are compared as the importer publishes them, so a change that the
 * importer removes does not count. `mailAddr` is not read.
 *
 * "No changed circle" is not "the same catalog": the map tables are in
 * `otherTables`, and the images, which are most of the download, are in
 * another file. `notCompared` in the result lists what a run did not look at.
 */
export interface CatalogSourceDiff {
  old: CatalogSourceSummary;
  new: CatalogSourceSummary;
  /** False when the two files are of different Comikets. */
  sameComiket: boolean;
  circles: {
    added: number;
    removed: number;
    /** In both files, with a difference in one or more of the fields below. */
    changed: number;
    unchanged: number;
  };
  /** Circles in both files whose field differs. One circle can be in many. */
  changedFields: Record<ComparedField, number>;
  /** The X link, which the crawler follows. */
  xURL: {
    /** No X link in the old file, one in the new file. */
    gained: number;
    /** An X link in the old file, none in the new file. */
    lost: number;
    /** A different X link in each file. */
    replaced: number;
    /** X links of circles that are only in the new file. */
    ofAddedCircles: number;
    /** X links of circles that are only in the old file. */
    ofRemovedCircles: number;
  };
  samples: {
    added: CircleSample[];
    removed: CircleSample[];
    changed: Record<ComparedField, FieldSample[]>;
  };
  /**
   * The event row and the tables that place a circle on a map, with the
   * columns that the importer publishes. `differentRows` counts the rows that are in one file
   * only, so a changed row counts twice.
   */
  otherTables: Record<OtherTable, OtherTableDiff>;
  /** The image databases (circle cuts and map images), when both are given. */
  images:
    | { compared: false }
    | { compared: true; same: boolean; oldSHA256: string; newSHA256: string };
  /** True when no circle, no other table and no compared image differs. */
  nothingDiffers: boolean;
  /** What this run did not compare. Never empty. */
  notCompared: string[];
}

export interface OtherTableDiff {
  old: number;
  new: number;
  differentRows: number;
}

// The importer reads these columns (tools/catalog-import.ts, buildArtifact).
// `info` has the cut size and the table size and origin on the map.
const otherTableQueries = {
  info: `SELECT comiketName, cutSizeW, cutSizeH, cutOriginX, cutOriginY,
                cutOffsetX, cutOffsetY, map2SizeW, map2SizeH, map2OriginX,
                map2OriginY FROM ComiketInfoWC`,
  dates: "SELECT id, year, month, day, weekday FROM ComiketDateWC",
  maps: "SELECT id, name, filename, x2, y2, w2, h2, rotate FROM ComiketMapWC",
  areas:
    "SELECT id, mapId, name, simpleName, x2, y2, w2, h2 FROM ComiketAreaWC",
  blocks: "SELECT id, areaId, name FROM ComiketBlockWC",
  floors: "SELECT id, name, day, mapId FROM ComiketFloorWC",
  mappings: "SELECT day, blockId, mapId, areaId, floorId FROM ComiketMappingWC",
  genres: "SELECT id, name, code, day FROM ComiketGenreWC",
  layouts:
    "SELECT blockId, spaceNo, xpos2, ypos2, layout, mapId, hallId FROM ComiketLayoutWC",
} as const;
export type OtherTable = keyof typeof otherTableQueries;
const otherTables = Object.keys(otherTableQueries) as OtherTable[];

export interface CatalogSourceSummary {
  sha256: string;
  comiketNo: number;
  circles: number;
  withXURL: number;
  withPixivURL: number;
  withDescription: number;
  circlesByDay: Record<string, number>;
}

export const comparedFields = [
  "day",
  // The block by its ID: two blocks can have the same name.
  "blockID",
  "space",
  "genre",
  "name",
  "kana",
  "penName",
  "bookName",
  "description",
  "websiteURL",
  "xURL",
  "pixivURL",
  "updateID",
] as const;
export type ComparedField = (typeof comparedFields)[number];

export interface CircleSample {
  wcID: number;
  name: string;
  day: number;
  space: string;
  xURL: string | null;
}

export interface FieldSample {
  wcID: number;
  name: string;
  old: string | null;
  new: string | null;
}

type Circle = Record<Exclude<ComparedField, "day">, string | null> & {
  wcID: number;
  day: number;
};

export async function diffCatalogSources(
  oldPath: string,
  newPath: string,
  sampleLimit = 20,
  images?: { oldPath: string; newPath: string },
): Promise<CatalogSourceDiff> {
  if (!Number.isSafeInteger(sampleLimit) || sampleLimit < 0) {
    throw new Error("The sample limit must be a non-negative integer.");
  }
  const [oldSide, newSide] = [
    await readSide(oldPath, "old"),
    await readSide(newPath, "new"),
  ];
  const diff: CatalogSourceDiff = {
    old: oldSide.summary,
    new: newSide.summary,
    sameComiket: oldSide.summary.comiketNo === newSide.summary.comiketNo,
    circles: { added: 0, removed: 0, changed: 0, unchanged: 0 },
    changedFields: countPerField(),
    xURL: {
      gained: 0,
      lost: 0,
      replaced: 0,
      ofAddedCircles: 0,
      ofRemovedCircles: 0,
    },
    samples: { added: [], removed: [], changed: samplesPerField() },
    otherTables: Object.fromEntries(
      otherTables.map((table) => [
        table,
        diffRows(oldSide.otherRows[table], newSide.otherRows[table]),
      ]),
    ) as Record<OtherTable, OtherTableDiff>,
    images: { compared: false },
    nothingDiffers: false,
    notCompared: [
      "Columns that the importer does not publish (for example mailAddr, memo, rss).",
      "Text is compared after a trim only. The importer also applies NFC and length limits, so a change of Unicode form alone shows as a change.",
    ],
  };
  if (images) {
    const [oldSHA256, newSHA256] = [
      await sha256OfFile(images.oldPath),
      await sha256OfFile(images.newPath),
    ];
    diff.images = {
      compared: true,
      same: oldSHA256 === newSHA256,
      oldSHA256,
      newSHA256,
    };
  } else {
    diff.notCompared.unshift(
      "The image database (circle cuts and map images), which is most of the download. Give --old-image and --new-image, or compare the second half of the MD5 pair of the refresh job with that of the active version.",
    );
  }
  for (const [wcID, before] of oldSide.circles) {
    const after = newSide.circles.get(wcID);
    if (!after) {
      diff.circles.removed += 1;
      if (before.xURL) diff.xURL.ofRemovedCircles += 1;
      if (diff.samples.removed.length < sampleLimit) {
        diff.samples.removed.push(circleSample(before));
      }
      continue;
    }
    let changed = false;
    for (const field of comparedFields) {
      const oldValue = fieldValue(before, field);
      const newValue = fieldValue(after, field);
      if (oldValue === newValue) continue;
      changed = true;
      diff.changedFields[field] += 1;
      if (diff.samples.changed[field].length < sampleLimit) {
        diff.samples.changed[field].push({
          wcID,
          name: after.name ?? "",
          old: oldValue,
          new: newValue,
        });
      }
    }
    if (before.xURL !== after.xURL) {
      if (!before.xURL) diff.xURL.gained += 1;
      else if (!after.xURL) diff.xURL.lost += 1;
      else diff.xURL.replaced += 1;
    }
    if (changed) diff.circles.changed += 1;
    else diff.circles.unchanged += 1;
  }
  for (const [wcID, after] of newSide.circles) {
    if (oldSide.circles.has(wcID)) continue;
    diff.circles.added += 1;
    if (after.xURL) diff.xURL.ofAddedCircles += 1;
    if (diff.samples.added.length < sampleLimit) {
      diff.samples.added.push(circleSample(after));
    }
  }
  diff.nothingDiffers =
    diff.sameComiket &&
    diff.old.circles === diff.new.circles &&
    diff.circles.added + diff.circles.removed + diff.circles.changed === 0 &&
    otherTables.every((table) => diff.otherTables[table].differentRows === 0) &&
    (!diff.images.compared || diff.images.same);
  return diff;
}

// Rows that are in one of the two lists only. A row that occurs twice in one
// list and once in the other counts once.
function diffRows(oldRows: string[], newRows: string[]): OtherTableDiff {
  const counts = new Map<string, number>();
  for (const row of oldRows) counts.set(row, (counts.get(row) ?? 0) + 1);
  for (const row of newRows) counts.set(row, (counts.get(row) ?? 0) - 1);
  let differentRows = 0;
  for (const count of counts.values()) differentRows += Math.abs(count);
  return { old: oldRows.length, new: newRows.length, differentRows };
}

async function readSide(
  path: string,
  label: string,
): Promise<{
  summary: CatalogSourceSummary;
  circles: Map<number, Circle>;
  otherRows: Record<OtherTable, string[]>;
}> {
  const sha256 = await sha256OfFile(path);
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    const events = database
      .prepare("SELECT comiketNo FROM ComiketInfoWC")
      .all() as Array<{ comiketNo: unknown }>;
    const comiketNo = events[0]?.comiketNo;
    if (
      events.length !== 1 ||
      !Number.isSafeInteger(comiketNo) ||
      Number(comiketNo) < 1
    ) {
      throw new Error(
        `The ${label} file must contain exactly one Comiket in ComiketInfoWC.`,
      );
    }
    const blockNames = new Map(
      (
        database.prepare("SELECT id, name FROM ComiketBlockWC").all() as Array<{
          id: number;
          name: string | null;
        }>
      ).map((block) => [block.id, block.name ?? `block ${block.id}`]),
    );
    const rows = database
      .prepare(
        `SELECT extension.WCId AS wcID, circle.day,
                circle.blockId AS blockID, circle.spaceNo, circle.spaceNoSub,
                circle.genreId AS genreID, circle.circleName AS name,
                circle.circleKana AS kana,
                circle.penName, circle.bookName, circle.url AS website,
                circle.description, extension.twitterURL, extension.pixivURL,
                COALESCE(circle.updateId, extension.WCId) AS updateID
         FROM ComiketCircleWC AS circle
         JOIN ComiketCircleExtend AS extension
           ON extension.comiketNo = circle.comiketNo AND extension.id = circle.id
         ORDER BY extension.WCId`,
      )
      .all() as Array<{
      wcID: number;
      day: number;
      blockID: number;
      spaceNo: number;
      spaceNoSub: number;
      genreID: number;
      name: string | null;
      kana: string | null;
      penName: string | null;
      bookName: string | null;
      website: string | null;
      description: string | null;
      twitterURL: string | null;
      pixivURL: string | null;
      updateID: number;
    }>;
    const circles = new Map<number, Circle>();
    const summary: CatalogSourceSummary = {
      sha256,
      comiketNo: Number(comiketNo),
      circles: rows.length,
      withXURL: 0,
      withPixivURL: 0,
      withDescription: 0,
      circlesByDay: {},
    };
    for (const row of rows) {
      if (!Number.isSafeInteger(row.wcID) || row.wcID < 1) {
        throw new Error(`The ${label} file has a circle with no WCID.`);
      }
      if (circles.has(row.wcID)) {
        throw new Error(`The ${label} file has WCID ${row.wcID} twice.`);
      }
      const links = sanitizeCatalogLinks(
        row.website,
        row.twitterURL,
        row.pixivURL,
      );
      const circle: Circle = {
        wcID: row.wcID,
        day: row.day,
        blockID: String(row.blockID),
        space: `${blockNames.get(row.blockID) ?? `block ${row.blockID}`}${String(
          row.spaceNo,
        ).padStart(2, "0")}${row.spaceNoSub === 0 ? "a" : "b"}`,
        genre: String(row.genreID),
        name: text(row.name),
        kana: text(row.kana),
        penName: text(row.penName),
        bookName: text(row.bookName),
        description: text(row.description),
        websiteURL: links.websiteURL,
        xURL: links.twitterURL,
        pixivURL: links.pixivURL,
        // A derived catalog shows a missing number as the WCID, so both
        // kinds of file are read that way.
        updateID: String(row.updateID),
      };
      circles.set(row.wcID, circle);
      if (circle.xURL) summary.withXURL += 1;
      if (circle.pixivURL) summary.withPixivURL += 1;
      if (circle.description) summary.withDescription += 1;
      summary.circlesByDay[row.day] = (summary.circlesByDay[row.day] ?? 0) + 1;
    }
    const otherRows = Object.fromEntries(
      otherTables.map((table) => [
        table,
        (
          database.prepare(otherTableQueries[table]).all() as Array<
            Record<string, unknown>
          >
        ).map((row) =>
          JSON.stringify(
            Object.values(row).map((value) =>
              typeof value === "string" ? value.trim() : value,
            ),
          ),
        ),
      ]),
    ) as Record<OtherTable, string[]>;
    return { summary, circles, otherRows };
  } finally {
    database.close();
  }
}

// An empty string and a missing value are the same to a reader.
function text(value: string | null): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

function fieldValue(circle: Circle, field: ComparedField): string | null {
  return field === "day" ? String(circle.day) : circle[field];
}

function circleSample(circle: Circle): CircleSample {
  return {
    wcID: circle.wcID,
    name: circle.name ?? "",
    day: circle.day,
    space: circle.space ?? "",
    xURL: circle.xURL,
  };
}

function countPerField(): Record<ComparedField, number> {
  return Object.fromEntries(
    comparedFields.map((field) => [field, 0]),
  ) as Record<ComparedField, number>;
}

function samplesPerField(): Record<ComparedField, FieldSample[]> {
  return Object.fromEntries(
    comparedFields.map((field) => [field, [] as FieldSample[]]),
  ) as Record<ComparedField, FieldSample[]>;
}

async function sha256OfFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

const catalogDiffUsage =
  "Usage: catalog:diff --old <main.sqlite> --new <main.sqlite> [--old-image <image.sqlite> --new-image <image.sqlite>] [--samples <count>]";

export function parseCatalogDiffArguments(args: string[]): {
  oldPath: string;
  newPath: string;
  sampleLimit: number;
  images?: { oldPath: string; newPath: string };
} {
  const values = new Map<string, string>();
  const keys = ["--old", "--new", "--old-image", "--new-image", "--samples"];
  // Some package-manager versions pass a bare "--" on to the script.
  const pairs = args.filter((value) => value !== "--");
  for (let index = 0; index < pairs.length; index += 2) {
    const key = pairs[index];
    const value = pairs[index + 1];
    if (
      key === undefined ||
      !keys.includes(key) ||
      value === undefined ||
      values.has(key)
    ) {
      throw new Error(catalogDiffUsage);
    }
    values.set(key, value);
  }
  const oldPath = values.get("--old");
  const newPath = values.get("--new");
  const oldImage = values.get("--old-image");
  const newImage = values.get("--new-image");
  // One image file alone compares nothing.
  if (
    !oldPath ||
    !newPath ||
    (oldImage === undefined) !== (newImage === undefined)
  ) {
    throw new Error(catalogDiffUsage);
  }
  const samples = values.get("--samples");
  const sampleLimit = samples === undefined ? 20 : Number(samples);
  if (!Number.isSafeInteger(sampleLimit) || sampleLimit < 0) {
    throw new Error("--samples must be a non-negative integer.");
  }
  return {
    oldPath,
    newPath,
    sampleLimit,
    ...(oldImage !== undefined && newImage !== undefined
      ? { images: { oldPath: oldImage, newPath: newImage } }
      : {}),
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { oldPath, newPath, sampleLimit, images } = parseCatalogDiffArguments(
    process.argv.slice(2),
  );
  const diff = await diffCatalogSources(oldPath, newPath, sampleLimit, images);
  process.stdout.write(`${JSON.stringify(diff, null, 2)}\n`);
  if (!diff.sameComiket) {
    process.stderr.write(
      `The files are of different Comikets (${diff.old.comiketNo} and ${diff.new.comiketNo}).\n`,
    );
    process.exitCode = 1;
  }
}
