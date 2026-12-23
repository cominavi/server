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
}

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
  "space",
  "genre",
  "name",
  "penName",
  "bookName",
  "description",
  "websiteURL",
  "xURL",
  "pixivURL",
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
  };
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
  return diff;
}

async function readSide(
  path: string,
  label: string,
): Promise<{ summary: CatalogSourceSummary; circles: Map<number, Circle> }> {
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
                circle.penName, circle.bookName, circle.url AS website,
                circle.description, extension.twitterURL, extension.pixivURL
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
      penName: string | null;
      bookName: string | null;
      website: string | null;
      description: string | null;
      twitterURL: string | null;
      pixivURL: string | null;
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
        space: `${blockNames.get(row.blockID) ?? `block ${row.blockID}`}${String(
          row.spaceNo,
        ).padStart(2, "0")}${row.spaceNoSub === 0 ? "a" : "b"}`,
        genre: String(row.genreID),
        name: text(row.name),
        penName: text(row.penName),
        bookName: text(row.bookName),
        description: text(row.description),
        websiteURL: links.websiteURL,
        xURL: links.twitterURL,
        pixivURL: links.pixivURL,
      };
      circles.set(row.wcID, circle);
      if (circle.xURL) summary.withXURL += 1;
      if (circle.pixivURL) summary.withPixivURL += 1;
      if (circle.description) summary.withDescription += 1;
      summary.circlesByDay[row.day] = (summary.circlesByDay[row.day] ?? 0) + 1;
    }
    return { summary, circles };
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

export function parseCatalogDiffArguments(args: string[]): {
  oldPath: string;
  newPath: string;
  sampleLimit: number;
} {
  const values = new Map<string, string>();
  // Some package-manager versions pass a bare "--" on to the script.
  const pairs = args.filter((value) => value !== "--");
  for (let index = 0; index < pairs.length; index += 2) {
    const key = pairs[index];
    const value = pairs[index + 1];
    if (
      (key !== "--old" && key !== "--new" && key !== "--samples") ||
      value === undefined ||
      values.has(key)
    ) {
      throw new Error(
        "Usage: catalog:diff --old <main.sqlite> --new <main.sqlite> [--samples <count>]",
      );
    }
    values.set(key, value);
  }
  const oldPath = values.get("--old");
  const newPath = values.get("--new");
  if (!oldPath || !newPath) {
    throw new Error(
      "Usage: catalog:diff --old <main.sqlite> --new <main.sqlite> [--samples <count>]",
    );
  }
  const samples = values.get("--samples");
  const sampleLimit = samples === undefined ? 20 : Number(samples);
  if (!Number.isSafeInteger(sampleLimit) || sampleLimit < 0) {
    throw new Error("--samples must be a non-negative integer.");
  }
  return { oldPath, newPath, sampleLimit };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { oldPath, newPath, sampleLimit } = parseCatalogDiffArguments(
    process.argv.slice(2),
  );
  const diff = await diffCatalogSources(oldPath, newPath, sampleLimit);
  process.stdout.write(`${JSON.stringify(diff, null, 2)}\n`);
  if (!diff.sameComiket) {
    process.stderr.write(
      `The files are of different Comikets (${diff.old.comiketNo} and ${diff.new.comiketNo}).\n`,
    );
    process.exitCode = 1;
  }
}
