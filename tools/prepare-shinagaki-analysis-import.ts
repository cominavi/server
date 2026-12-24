import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  activeCondition,
  comparableLabel,
  compareLabels,
  fail,
  guardStatement,
  importCondition,
  isRecord,
  type LabelChanges,
  type LiveState,
  liveStateQuery,
  parseLiveState,
  type PriceChange,
  quote,
  sha256,
  validEvent,
  wayBackSQL,
} from "./shinagaki-analysis-live";

type AnalysisStatus = "complete" | "partial" | "insufficient";

interface AnalysisIndexEntry {
  tweet_id: string;
  tweet_url: string;
  author_handle: string;
  model: string;
  status: AnalysisStatus;
  overall_confidence: number;
  product_count: number;
  offer_count: number;
}

interface AnalysisResult {
  status: AnalysisStatus;
  overall_confidence: number;
  products: unknown[];
  offers: unknown[];
  conflicts: unknown[];
  circle: Record<string, unknown>;
  event: Record<string, unknown>;
  [key: string]: unknown;
}

interface ProductionUpdate {
  updateKind: string;
  stateKind: string;
  confidence: string;
  post: {
    id: string;
    author: { handle: string };
    media: unknown[];
  };
  circles: Array<{ wcID: number }>;
}

interface ProductionSnapshot {
  publicationRevision: string;
  publicationGeneration: number;
  updates: ProductionUpdate[];
}

interface ProductionPostAuthority {
  authorHandle: string;
  /** Of the menu updates only, like the circles. */
  confidences: Set<string>;
  wcIDs: Set<number>;
  /** The circles of each other update, such as an attendance. */
  otherWCIDs: Set<number>[];
}

interface PreparedRecord {
  postID: string;
  wcID: number;
  authorHandle: string;
  model: string;
  status: AnalysisStatus;
  overallConfidence: number;
  productCount: number;
  offerCount: number;
  conflictCount: number;
  resultSHA256: string;
  resultJSON: string;
}

interface PackageManifest {
  eventNumber: number;
  snapshotRevision: string;
  packagedCount: number;
}

export interface ShinagakiAnalysisImportOptions {
  archivePath: string;
  /** Output root of `cominavi-labeling package`: manifest.json and output/. */
  extractedDirectory: string;
  productionSnapshotPath: string;
  /** The answer of the target database to `liveStateQuery`. */
  liveStatePath: string;
  /** List of `<post> <circle>`: not shown at that circle. */
  leftOutPath: string;
  /** List of `<post>`: not shown at all. */
  neverShowPath: string;
  eventNumber: number;
  importedAt?: number;
  /** Permits labels that are older than the live ones. */
  allowOlder?: boolean;
  /** Permits a package from an earlier crawl than the live labels. */
  allowEarlierCrawl?: boolean;
  /** Permits changed labels when one of the two does not state its time. */
  allowUnknownAge?: boolean;
  /** Permits exactly this number of posts to lose their label. */
  allowRemoved?: number;
}

interface ImportRisk {
  text: string;
  flag: string;
  permitted: boolean;
}

/** What the two lists of hidden posts mean for this package and target. */
interface HiddenPosts {
  leftOutCount: number;
  neverShowCount: number;
  /** Posts that the snapshot of the package still has at a listed circle. */
  leftOut: string[];
  neverShow: string[];
  /** Labels of never-show posts that the target serves now. */
  live: string[];
}

export interface ShinagakiAnalysisImportPlan {
  summary: ShinagakiAnalysisImportSummary;
  live: LiveState;
  changes: LabelChanges;
  /** What needs a flag, also when the flag was given. */
  risks: ImportRisk[];
  hidden: HiddenPosts;
  /** Why the import must not be written; undefined when it can be. */
  refusal?: string;
  /** The SQL files of the import, to run in this order. */
  importParts: string[];
  wayBackSQL: string;
}

export interface ShinagakiAnalysisImportSummary {
  eventNumber: number;
  revision: string;
  sourceArchiveSHA256: string;
  sourceIndexSHA256: string;
  sourceSnapshotRevision: string;
  sourceSnapshotGeneration: number;
  models: Record<string, number>;
  recordCount: number;
  completeCount: number;
  partialCount: number;
  insufficientCount: number;
  productCount: number;
  offerCount: number;
  conflictRecordCount: number;
  conflictCount: number;
  resultJSONBytes: number;
  sqlBytes: number;
  maximumStatementBytes: number;
}

const digestPattern = /^[0-9a-f]{64}$/;
const postIDPattern = /^[0-9]{1,24}$/;
const handlePattern = /^[A-Za-z0-9_]{1,15}$/;
const resultFilePattern = /^[0-9]{1,24}\.json$/;
const maximumSQLStatementBytes = 100_000;
/** Of one SQL file; the time that D1 is blocked grows with it. */
const maximumPartBytes = 1_000_000;
const maximumListedChanges = 20;

/** Checks a package against its target. Writes nothing. */
export async function planShinagakiAnalysisImport(
  options: ShinagakiAnalysisImportOptions,
): Promise<ShinagakiAnalysisImportPlan> {
  const eventNumber = validEvent(options.eventNumber);
  const importedAt = options.importedAt ?? Math.floor(Date.now() / 1_000);
  if (!Number.isSafeInteger(importedAt) || importedAt < 0)
    fail("Import timestamp must be a nonnegative Unix timestamp.");

  const archivePath = resolve(options.archivePath);
  const extractedDirectory = resolve(options.extractedDirectory);
  const productionSnapshotPath = resolve(options.productionSnapshotPath);
  const indexPath = join(extractedDirectory, "output/index.jsonl");
  const resultsDirectory = join(extractedDirectory, "output/results");

  const manifest = await readManifest(extractedDirectory);
  const leftOutPosts = parseLeftOut(
    await readFile(resolve(options.leftOutPath), "utf8"),
  );
  const neverShowPosts = parseNeverShow(
    await readFile(resolve(options.neverShowPath), "utf8"),
  );
  const [archiveBytes, indexBytes, snapshotBytes, liveBytes, resultNames] =
    await Promise.all([
      readFile(archivePath),
      readFile(indexPath),
      readFile(productionSnapshotPath),
      readFile(resolve(options.liveStatePath)),
      readdir(resultsDirectory),
    ]);
  const sourceArchiveSHA256 = sha256(archiveBytes);
  const sourceIndexSHA256 = sha256(indexBytes);
  const indexEntries = parseIndex(indexBytes.toString("utf8"));
  const productionSnapshot = parseProductionSnapshot(
    snapshotBytes.toString("utf8"),
  );
  const live = parseLiveState(liveBytes.toString("utf8"));
  const packageCrawlGeneration = validateTarget({
    eventNumber,
    manifest,
    snapshotRevision: productionSnapshot.publicationRevision,
    snapshotGeneration: productionSnapshot.publicationGeneration,
    live,
  });
  const productionPosts = productionAuthority(productionSnapshot);

  const resultFiles = resultNames
    .filter((name) => resultFilePattern.test(name))
    .sort((left, right) => left.localeCompare(right));
  if (resultFiles.length === 0)
    fail("The analysis archive has no result files.");
  if (resultFiles.length !== indexEntries.size) {
    fail(
      `Analysis result/index cardinality mismatch: ${resultFiles.length} results, ${indexEntries.size} index rows.`,
    );
  }
  if (manifest.packagedCount !== resultFiles.length)
    fail(
      `manifest.json states ${manifest.packagedCount} labels, but output/results has ${resultFiles.length}: they are not from one package.`,
    );

  const records: PreparedRecord[] = [];
  const labels: ReturnType<typeof comparableLabel>[] = [];
  const hidden: HiddenPosts = {
    leftOutCount: leftOutPosts.size,
    neverShowCount: neverShowPosts.size,
    leftOut: [],
    neverShow: [],
    live: [...live.labels.keys()].filter((id) => neverShowPosts.has(id)),
  };
  const models = new Set<string>();
  for (const resultName of resultFiles) {
    const postID = basename(resultName, ".json");
    const index = indexEntries.get(postID);
    if (!index) fail(`Result ${postID} is missing from output/index.jsonl.`);
    const rawResult = await readFile(
      join(resultsDirectory, resultName),
      "utf8",
    );
    const result = parseAnalysisResult(rawResult, postID);
    const authority = productionPosts.get(postID);
    if (!authority)
      fail(`Analysis post ${postID} is absent from the production snapshot.`);
    validateIndexAndAuthority(index, result, authority);
    // A post can belong to several circles: both halves of a table, or one
    // account on two days. The analysis is served by post, so the record is
    // filed under the lowest WCID only to satisfy the catalog foreign key.
    const wcID = Math.min(...authority.wcIDs);
    if (neverShowPosts.has(postID)) hidden.neverShow.push(postID);
    if (leftOutPosts.get(postID)?.isDisjointFrom(authority.wcIDs) === false)
      hidden.leftOut.push(postID);
    const resultJSON = JSON.stringify(result);
    const resultSHA256 = sha256(resultJSON);
    labels.push(
      comparableLabel({
        postID,
        wcID,
        model: index.model,
        resultSHA256,
        result,
      }),
    );
    records.push({
      postID,
      wcID,
      authorHandle: authority.authorHandle,
      model: index.model,
      status: result.status,
      overallConfidence: result.overall_confidence,
      productCount: result.products.length,
      offerCount: result.offers.length,
      conflictCount: result.conflicts.length,
      resultSHA256,
      resultJSON,
    });
    models.add(index.model);
  }
  for (const postID of indexEntries.keys()) {
    if (!records.some((record) => record.postID === postID))
      fail(`Index post ${postID} is missing its result file.`);
  }
  if (models.size === 0 || models.size > 20)
    fail(`Analysis model count must be from 1 to 20; found ${models.size}.`);
  const modelCounts = Object.fromEntries(
    [...models]
      .sort((left, right) => left.localeCompare(right))
      .map((model) => [
        model,
        records.filter((record) => record.model === model).length,
      ]),
  );
  const modelsJSON = JSON.stringify(modelCounts);

  const revision = analysisRevision({
    eventNumber,
    snapshotRevision: productionSnapshot.publicationRevision,
    snapshotGeneration: productionSnapshot.publicationGeneration,
    records,
  });
  const counts = analysisCounts(records);
  const { guard, rows, activation } = analysisImportStatements({
    eventNumber,
    importedAt,
    revision,
    sourceArchiveSHA256,
    sourceIndexSHA256,
    sourceSnapshotRevision: productionSnapshot.publicationRevision,
    sourceSnapshotGeneration: productionSnapshot.publicationGeneration,
    modelsJSON,
    modelCount: models.size,
    records,
    counts,
    condition: importCondition(live, revision, importedAt),
  });
  let maximumStatementBytes = 0;
  for (const statement of [guard, ...rows, ...activation]) {
    const byteCount = Buffer.byteLength(statement);
    maximumStatementBytes = Math.max(maximumStatementBytes, byteCount);
    if (byteCount > maximumSQLStatementBytes) {
      fail(
        `Generated SQL statement exceeds D1's ${maximumSQLStatementBytes}-byte limit: ${byteCount} bytes.`,
      );
    }
  }
  const importParts = splitStatements(guard, rows, activation);
  const changes = compareLabels(live.labels, labels);
  const risks = importRisks(options, live, changes, packageCrawlGeneration);
  const open = risks.filter((risk) => !risk.permitted);
  const refusal =
    hiddenRefusal(hidden) ??
    (live.activeImport?.revision === revision
      ? "This package is live already. There is nothing to import."
      : open.length > 0
        ? `Refused: ${open.map((risk) => `${risk.text} (${risk.flag} permits this)`).join("; ")}.`
        : undefined);

  return {
    summary: {
      eventNumber,
      revision,
      sourceArchiveSHA256,
      sourceIndexSHA256,
      sourceSnapshotRevision: productionSnapshot.publicationRevision,
      sourceSnapshotGeneration: productionSnapshot.publicationGeneration,
      models: modelCounts,
      ...counts,
      sqlBytes: Buffer.byteLength(importParts.join("")),
      maximumStatementBytes,
    },
    live,
    changes,
    risks,
    hidden,
    ...(refusal === undefined ? {} : { refusal }),
    importParts,
    wayBackSQL: wayBackSQL(live, revision, importedAt),
  };
}

/**
 * D1 answers no other request while a file runs, so the rows go in small
 * files. Clients see the earlier labels until the last file, which must stay
 * one file: a guard, the activation, and a guard.
 */
function splitStatements(
  guard: string,
  rows: string[],
  activation: string[],
): string[] {
  const parts: string[] = [];
  let part = `${guard}\n`;
  for (const row of rows) {
    if (Buffer.byteLength(part) + Buffer.byteLength(row) >= maximumPartBytes) {
      parts.push(part);
      part = `${guard}\n`;
    }
    part += `${row}\n`;
  }
  return [...parts, part, `${[guard, ...activation].join("\n")}\n`];
}

/** Writes the import and its way back into a new directory. */
export async function writeShinagakiAnalysisImport(
  plan: ShinagakiAnalysisImportPlan,
  outputDirectory: string,
): Promise<{ partPaths: string[]; wayBackPath: string }> {
  if (plan.refusal !== undefined) fail(plan.refusal);
  const directory = resolve(outputDirectory);
  // Fails when it exists: files of two imports must never mix.
  await mkdir(directory);
  const width = Math.max(2, String(plan.importParts.length).length);
  const partPaths = plan.importParts.map((_, index) =>
    join(directory, `part-${String(index + 1).padStart(width, "0")}.sql`),
  );
  // Not beside the parts: a loop over all files must not undo the import.
  const wayBackPath = join(directory, "way-back", "way-back.sql");
  try {
    await mkdir(dirname(wayBackPath));
    await writeFile(wayBackPath, plan.wayBackSQL, "utf8");
    for (const [index, path] of partPaths.entries())
      await writeFile(path, plan.importParts[index]!, "utf8");
  } catch (error) {
    await rm(directory, { recursive: true });
    throw error;
  }
  return { partPaths, wayBackPath };
}

/** What the operator reads before a file is written. */
export function describeShinagakiAnalysisImport(
  plan: ShinagakiAnalysisImportPlan,
): string {
  const { summary, live, changes } = plan;
  const event = `C${summary.eventNumber}`;
  const changedPosts = new Set(
    changes.priceChanges.map((change) => change.postID),
  ).size;
  const priceCount = changes.priceChanges.reduce(
    (total, { from, to }) => total + Math.min(from.length, to.length),
    0,
  );
  const lines = [
    `Target: ${event}, catalog ${live.catalogVersion}`,
    live.activeImport
      ? `Live labels: ${live.activeImport.recordCount} posts from crawl ${live.activeImport.crawlGeneration}, import ${live.activeImport.revision}`
      : "Live labels: none",
    `Package: ${summary.recordCount} posts from crawl ${summary.sourceSnapshotGeneration}, import ${summary.revision}`,
    ...Object.entries(summary.models).map(
      ([model, count]) => `  ${count} from ${model}`,
    ),
    ...(live.activeCrawlGeneration !== null &&
    live.activeCrawlGeneration !== summary.sourceSnapshotGeneration
      ? [
          `Note: the package is from crawl ${summary.sourceSnapshotGeneration}, the target serves crawl ${live.activeCrawlGeneration}.`,
        ]
      : []),
    "",
    "Posts",
    `  new        ${changes.added.length}`,
    `  replaced   ${changes.replaced.length} (${changes.otherModel.length} by a label of another model)`,
    `  removed    ${changes.removed.length}`,
    `  unchanged  ${changes.unchanged.length}`,
    `Older than the live label of the same model: ${changes.older.length}`,
    `Older than the live label of another model: ${changes.olderOtherModel}`,
    `Age not known: ${changes.unknownAge.length}`,
    `Prices changed: ${priceCount} items in ${changedPosts} posts`,
    `Hidden posts: ${plan.hidden.leftOutCount} on the left-out list, ${plan.hidden.neverShowCount} on the never-show list; the target serves ${plan.hidden.live.length} never-show labels now`,
    ...firstOf(changes.priceChanges, priceChangeLine),
    `Items of replaced posts: ${changes.itemsAdded} only in the package, ${changes.itemsRemoved} only in the live labels`,
  ];
  for (const risk of plan.risks)
    lines.push(
      `${risk.permitted ? "PERMITTED" : "REFUSED"} (${risk.flag}): ${risk.text}`,
    );
  for (const [title, posts] of [
    ["Removed posts", changes.removed],
    ["Older labels", changes.older],
    ["Labels of unknown age", changes.unknownAge],
  ] as const) {
    if (posts.length > 0)
      lines.push(`${title}:`, ...firstOf(posts, (postID) => `  ${postID}`));
  }
  return `${lines.join("\n")}\n`;
}

function priceChangeLine(change: PriceChange): string {
  const text = (prices: PriceChange["from"]) =>
    prices.map((price) => price ?? "no price").join(", ");
  // The name is text that a model read from a stranger's picture.
  const item = JSON.stringify(change.item.slice(0, 80));
  return `  ${change.postID} ${item}: ${text(change.from)} -> ${text(change.to)}`;
}

function firstOf<Value>(
  values: readonly Value[],
  line: (value: Value) => string,
): string[] {
  const shown = values.slice(0, maximumListedChanges).map(line);
  return values.length > shown.length
    ? [...shown, `  and ${values.length - shown.length} more`]
    : shown;
}

/** The `<post> <circle>` list that the builder of the snapshot reads. */
export function parseLeftOut(contents: string): Map<string, Set<number>> {
  const posts = new Map<string, Set<number>>();
  for (const [postID, circle] of listEntries(
    contents,
    /^([0-9]{1,24})\s+([1-9][0-9]{0,14})$/,
    "left-out",
  )) {
    const circles = posts.get(postID!) ?? new Set<number>();
    posts.set(postID!, circles.add(Number(circle)));
  }
  return posts;
}

export function parseNeverShow(contents: string): Set<string> {
  const entries = listEntries(contents, /^([0-9]{1,24})$/, "never-show");
  return new Set(entries.map(([postID]) => postID!));
}

/** Text after `#` is a comment. Any other line must fit the pattern. */
function listEntries(
  contents: string,
  pattern: RegExp,
  list: string,
): string[][] {
  const entries = contents.split(/\r?\n/).flatMap((line, index) => {
    const entry = line.replace(/#.*$/, "").trim();
    if (!entry) return [];
    const match = pattern.exec(entry);
    // A line that is skipped would show a post that somebody hid.
    if (!match) fail(`Line ${index + 1} of the ${list} list is invalid.`);
    return [match.slice(1)];
  });
  // The lists only grow. An empty one is a file that was not written.
  if (entries.length === 0) fail(`The ${list} list is empty.`);
  return entries;
}

async function readManifest(directory: string): Promise<PackageManifest> {
  let value: unknown;
  try {
    value = JSON.parse(
      await readFile(join(directory, "manifest.json"), "utf8"),
    );
  } catch {
    fail(
      "The package has no readable manifest.json beside output/. Pass the output directory of `cominavi-labeling package` as --extracted.",
    );
  }
  if (!isRecord(value)) fail("The package manifest is not an object.");
  const snapshotRevision = requiredString(
    value.source_snapshot_revision,
    "manifest source_snapshot_revision",
  );
  if (!digestPattern.test(snapshotRevision))
    fail("The manifest source_snapshot_revision is invalid.");
  return {
    eventNumber: positiveInteger(value.event_number, "manifest event_number"),
    snapshotRevision,
    packagedCount: positiveInteger(
      value.packaged_count,
      "manifest packaged_count",
    ),
  };
}

/**
 * A package is for one event and one catalog. It states the crawl snapshot it
 * was made for, and the target states the catalog of each crawl snapshot.
 * Returns the generation of that crawl.
 */
function validateTarget(input: {
  eventNumber: number;
  manifest: PackageManifest;
  snapshotRevision: string;
  snapshotGeneration: number;
  live: LiveState;
}): number {
  const { eventNumber, manifest, snapshotRevision, live } = input;
  const target = `C${live.eventNumber} with catalog ${live.catalogVersion}`;
  if (live.eventNumber !== eventNumber)
    fail(
      `--event-number is C${eventNumber}, but the live state is from ${target}.`,
    );
  if (manifest.eventNumber !== eventNumber)
    fail(
      `The package is for C${manifest.eventNumber}, but the target is ${target}.`,
    );
  const crawlOf = (revision: string) => {
    const crawl = live.crawls.get(revision);
    if (!crawl) return "a catalog that the target does not know";
    return `catalog ${crawl.catalogVersion ?? `with source ${crawl.catalogSHA256}`}`;
  };
  if (manifest.snapshotRevision !== snapshotRevision)
    fail(
      `The package was made for crawl snapshot ${manifest.snapshotRevision} (${crawlOf(manifest.snapshotRevision)}), but --production-snapshot is ${snapshotRevision} (${crawlOf(snapshotRevision)}). Use the snapshot file of the package.`,
    );
  const crawl = live.crawls.get(manifest.snapshotRevision);
  if (!crawl || crawl.catalogSHA256 !== live.catalogSHA256)
    fail(
      `The package was made for crawl snapshot ${manifest.snapshotRevision} (${crawlOf(manifest.snapshotRevision)}), but the target is ${target}.`,
    );
  if (crawl.generation !== input.snapshotGeneration)
    fail(
      `--production-snapshot states crawl ${input.snapshotGeneration}, but the target has this snapshot as crawl ${crawl.generation}.`,
    );
  return crawl.generation;
}

/** No flag permits a hidden post. */
function hiddenRefusal(hidden: HiddenPosts): string | undefined {
  const { leftOut, neverShow } = hidden;
  if (neverShow.length > 0)
    return `Refused: ${neverShow.length} posts of the package are on the never-show list: ${firstOf(neverShow, String).join(", ")}. Package again without them.`;
  if (leftOut.length > 0)
    return `Refused: the snapshot of the package still has ${leftOut.length} posts at a circle of the left-out list: ${firstOf(leftOut, String).join(", ")}. Package again with a snapshot that was built with this list.`;
  return undefined;
}

function importRisks(
  options: ShinagakiAnalysisImportOptions,
  live: LiveState,
  changes: LabelChanges,
  packageCrawlGeneration: number,
): ImportRisk[] {
  const { older, removed, unknownAge } = changes;
  const risks: ImportRisk[] = [];
  if (
    live.activeImport &&
    packageCrawlGeneration < live.activeImport.crawlGeneration
  )
    risks.push({
      text: `the package is from crawl ${packageCrawlGeneration}, the live labels are from crawl ${live.activeImport.crawlGeneration}`,
      flag: "--allow-earlier-crawl",
      permitted: options.allowEarlierCrawl ?? false,
    });
  if (older.length > 0)
    risks.push({
      text: `${older.length} labels are older than the live label of the same post and model`,
      flag: "--allow-older",
      permitted: options.allowOlder ?? false,
    });
  if (unknownAge.length > 0)
    risks.push({
      text: `${unknownAge.length} labels replace a different label of the same model, and the tool cannot tell which one is newer (labeling.labeled_at is missing)`,
      flag: "--allow-unknown-age",
      permitted: options.allowUnknownAge ?? false,
    });
  // The usual sign of an old package: equal labels, but fewer of them.
  if (removed.length > 0)
    risks.push({
      text: `${removed.length} posts lose their label`,
      flag: `--allow-removed ${removed.length}`,
      permitted: options.allowRemoved === removed.length,
    });
  return risks;
}

function parseIndex(contents: string): Map<string, AnalysisIndexEntry> {
  const entries = new Map<string, AnalysisIndexEntry>();
  for (const [index, line] of contents.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      fail(`Index line ${index + 1} is not valid JSON.`);
    }
    if (!isRecord(value)) fail(`Index line ${index + 1} is not an object.`);
    const entry: AnalysisIndexEntry = {
      tweet_id: requiredString(value.tweet_id, "index tweet_id"),
      tweet_url: requiredString(value.tweet_url, "index tweet_url"),
      author_handle: requiredString(value.author_handle, "index author_handle"),
      model: requiredString(value.model, "index model"),
      status: analysisStatus(value.status, "index status"),
      overall_confidence: boundedConfidence(
        value.overall_confidence,
        "index overall_confidence",
      ),
      product_count: nonnegativeInteger(
        value.product_count,
        "index product_count",
      ),
      offer_count: nonnegativeInteger(value.offer_count, "index offer_count"),
    };
    if (!postIDPattern.test(entry.tweet_id))
      fail(`Index post ID ${entry.tweet_id} is invalid.`);
    if (!entry.tweet_url.endsWith(`/status/${entry.tweet_id}`))
      fail(`Index URL does not bind post ${entry.tweet_id}.`);
    if (entry.model.trim().length === 0 || entry.model.length > 100)
      fail(`Index model for post ${entry.tweet_id} is invalid.`);
    if (entries.has(entry.tweet_id))
      fail(`Index post ${entry.tweet_id} is duplicated.`);
    entries.set(entry.tweet_id, entry);
  }
  return entries;
}

function parseProductionSnapshot(contents: string): ProductionSnapshot {
  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch {
    fail("Production snapshot is not valid JSON.");
  }
  if (!isRecord(value)) fail("Production snapshot is not an object.");
  const publicationRevision = requiredString(
    value.publicationRevision,
    "production publicationRevision",
  );
  const publicationGeneration = positiveInteger(
    value.publicationGeneration,
    "production publicationGeneration",
  );
  if (!digestPattern.test(publicationRevision))
    fail("Production publication revision is invalid.");
  if (!Array.isArray(value.updates))
    fail("Production snapshot updates are missing.");
  return {
    publicationRevision,
    publicationGeneration,
    updates: value.updates as ProductionUpdate[],
  };
}

function productionAuthority(
  snapshot: ProductionSnapshot,
): Map<string, ProductionPostAuthority> {
  const posts = new Map<string, ProductionPostAuthority>();
  for (const update of snapshot.updates) {
    if (
      !isRecord(update) ||
      !isRecord(update.post) ||
      !postIDPattern.test(String(update.post.id)) ||
      !isRecord(update.post.author) ||
      !handlePattern.test(String(update.post.author.handle)) ||
      !Array.isArray(update.post.media) ||
      !Array.isArray(update.circles)
    ) {
      fail("Production snapshot contains an invalid update.");
    }
    const postID = String(update.post.id);
    const authorHandle = String(update.post.author.handle);
    const existing = posts.get(postID) ?? {
      authorHandle,
      confidences: new Set<string>(),
      wcIDs: new Set<number>(),
      otherWCIDs: [],
    };
    if (existing.authorHandle.toLowerCase() !== authorHandle.toLowerCase())
      fail(`Production post ${postID} has inconsistent author handles.`);
    const wcIDs = new Set<number>();
    for (const circle of update.circles) {
      if (
        !isRecord(circle) ||
        !Number.isSafeInteger(circle.wcID) ||
        circle.wcID <= 0
      )
        fail(`Production post ${postID} has an invalid WCID.`);
      wcIDs.add(circle.wcID);
    }
    if (
      update.updateKind === "shinagaki_published" &&
      update.stateKind === "shinagaki"
    ) {
      existing.confidences.add(String(update.confidence));
      existing.wcIDs = existing.wcIDs.union(wcIDs);
    } else existing.otherWCIDs.push(wcIDs);
    posts.set(postID, existing);
  }
  return posts;
}

function parseAnalysisResult(contents: string, postID: string): AnalysisResult {
  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch {
    fail(`Analysis result ${postID} is not valid JSON.`);
  }
  if (
    !isRecord(value) ||
    !Array.isArray(value.products) ||
    !Array.isArray(value.offers) ||
    !Array.isArray(value.conflicts) ||
    !isRecord(value.circle) ||
    !isRecord(value.event)
  ) {
    fail(`Analysis result ${postID} is missing required fields.`);
  }
  return {
    ...value,
    status: analysisStatus(value.status, `result ${postID} status`),
    overall_confidence: boundedConfidence(
      value.overall_confidence,
      `result ${postID} overall_confidence`,
    ),
    products: value.products,
    offers: value.offers,
    conflicts: value.conflicts,
    circle: value.circle,
    event: value.event,
  };
}

function validateIndexAndAuthority(
  index: AnalysisIndexEntry,
  result: AnalysisResult,
  authority: ProductionPostAuthority,
): void {
  if (index.status !== result.status)
    fail(`Analysis post ${index.tweet_id} has inconsistent statuses.`);
  if (index.overall_confidence !== result.overall_confidence)
    fail(`Analysis post ${index.tweet_id} has inconsistent confidence.`);
  if (index.product_count !== result.products.length)
    fail(`Analysis post ${index.tweet_id} has inconsistent product counts.`);
  if (index.offer_count !== result.offers.length)
    fail(`Analysis post ${index.tweet_id} has inconsistent offer counts.`);
  if (
    index.author_handle.toLowerCase() !== authority.authorHandle.toLowerCase()
  ) {
    fail(
      `Analysis post ${index.tweet_id} does not match its production author.`,
    );
  }
  if (
    authority.confidences.size !== 1 ||
    !authority.confidences.has("high") ||
    authority.wcIDs.size === 0
  ) {
    fail(
      `Analysis post ${index.tweet_id} is not a high-confidence production Shinagaki post of a circle.`,
    );
  }
  // An attendance is often less certain than the menu in the same post. Its
  // confidence does not matter, but other circles put the menu in doubt.
  if (
    authority.otherWCIDs.some(
      (wcIDs) => wcIDs.symmetricDifference(authority.wcIDs).size > 0,
    )
  ) {
    fail(
      `Analysis post ${index.tweet_id} has a menu and another update for different circles.`,
    );
  }
}

function analysisRevision(input: {
  eventNumber: number;
  snapshotRevision: string;
  snapshotGeneration: number;
  records: PreparedRecord[];
}): string {
  const digest = createHash("sha256");
  digest.update("cominavi-shinagaki-analysis-v1\0");
  digest.update(
    `${input.eventNumber}\0${input.snapshotRevision}\0${input.snapshotGeneration}\0`,
  );
  for (const record of input.records) {
    digest.update(
      `${record.postID}\0${record.wcID}\0${record.authorHandle}\0${record.model}\0${record.status}\0${record.overallConfidence}\0${record.productCount}\0${record.offerCount}\0${record.conflictCount}\0${record.resultSHA256}\0`,
    );
  }
  return digest.digest("hex");
}

function analysisCounts(records: PreparedRecord[]) {
  return {
    recordCount: records.length,
    completeCount: records.filter((record) => record.status === "complete")
      .length,
    partialCount: records.filter((record) => record.status === "partial")
      .length,
    insufficientCount: records.filter(
      (record) => record.status === "insufficient",
    ).length,
    productCount: records.reduce(
      (total, record) => total + record.productCount,
      0,
    ),
    offerCount: records.reduce((total, record) => total + record.offerCount, 0),
    conflictRecordCount: records.filter((record) => record.conflictCount > 0)
      .length,
    conflictCount: records.reduce(
      (total, record) => total + record.conflictCount,
      0,
    ),
    resultJSONBytes: records.reduce(
      (total, record) => total + Buffer.byteLength(record.resultJSON),
      0,
    ),
  };
}

function analysisImportStatements(input: {
  eventNumber: number;
  importedAt: number;
  revision: string;
  sourceArchiveSHA256: string;
  sourceIndexSHA256: string;
  sourceSnapshotRevision: string;
  sourceSnapshotGeneration: number;
  modelsJSON: string;
  modelCount: number;
  records: PreparedRecord[];
  counts: ReturnType<typeof analysisCounts>;
  condition: string;
}): { guard: string; rows: string[]; activation: string[] } {
  const { counts } = input;
  // In front of each file: the live labels can change between two of them.
  const guard = guardStatement(
    input.eventNumber,
    input.condition,
    "the live labels or the catalog changed after the check, prepare again",
  );
  const rows = [
    `INSERT INTO shinagaki_analysis_versions (event_number,revision,schema_version,source_archive_sha256,source_index_sha256,source_snapshot_revision,source_snapshot_generation,models_json,model_count,record_count,complete_count,partial_count,insufficient_count,product_count,offer_count,conflict_record_count,conflict_count,result_json_bytes,imported_at) VALUES (${input.eventNumber},${quote(input.revision)},1,${quote(input.sourceArchiveSHA256)},${quote(input.sourceIndexSHA256)},${quote(input.sourceSnapshotRevision)},${input.sourceSnapshotGeneration},${quote(input.modelsJSON)},${input.modelCount},${counts.recordCount},${counts.completeCount},${counts.partialCount},${counts.insufficientCount},${counts.productCount},${counts.offerCount},${counts.conflictRecordCount},${counts.conflictCount},${counts.resultJSONBytes},${input.importedAt}) ON CONFLICT(event_number,revision) DO NOTHING;`,
  ];
  for (const record of input.records) {
    rows.push(
      `INSERT INTO shinagaki_analysis_records (event_number,revision,post_id,wc_id,author_handle,model,status,overall_confidence,product_count,offer_count,conflict_count,result_sha256,result_json) VALUES (${input.eventNumber},${quote(input.revision)},${quote(record.postID)},${record.wcID},${quote(record.authorHandle)},${quote(record.model)},${quote(record.status)},${record.overallConfidence},${record.productCount},${record.offerCount},${record.conflictCount},${quote(record.resultSHA256)},${quote(record.resultJSON)}) ON CONFLICT(event_number,revision,post_id) DO NOTHING;`,
    );
  }
  const activation = [
    `INSERT INTO shinagaki_analysis_heads (event_number,revision,updated_at) SELECT version.event_number,version.revision,${input.importedAt} FROM shinagaki_analysis_versions AS version WHERE version.event_number=${input.eventNumber} AND version.revision=${quote(input.revision)} AND version.record_count=(SELECT COUNT(*) FROM shinagaki_analysis_records AS record WHERE record.event_number=version.event_number AND record.revision=version.revision) AND version.complete_count=(SELECT COUNT(*) FROM shinagaki_analysis_records AS record WHERE record.event_number=version.event_number AND record.revision=version.revision AND record.status='complete') AND version.partial_count=(SELECT COUNT(*) FROM shinagaki_analysis_records AS record WHERE record.event_number=version.event_number AND record.revision=version.revision AND record.status='partial') AND version.insufficient_count=(SELECT COUNT(*) FROM shinagaki_analysis_records AS record WHERE record.event_number=version.event_number AND record.revision=version.revision AND record.status='insufficient') AND version.product_count=(SELECT SUM(record.product_count) FROM shinagaki_analysis_records AS record WHERE record.event_number=version.event_number AND record.revision=version.revision) AND version.offer_count=(SELECT SUM(record.offer_count) FROM shinagaki_analysis_records AS record WHERE record.event_number=version.event_number AND record.revision=version.revision) AND version.conflict_record_count=(SELECT COUNT(*) FROM shinagaki_analysis_records AS record WHERE record.event_number=version.event_number AND record.revision=version.revision AND record.conflict_count>0) AND version.conflict_count=(SELECT SUM(record.conflict_count) FROM shinagaki_analysis_records AS record WHERE record.event_number=version.event_number AND record.revision=version.revision) AND version.result_json_bytes=(SELECT SUM(length(CAST(record.result_json AS BLOB))) FROM shinagaki_analysis_records AS record WHERE record.event_number=version.event_number AND record.revision=version.revision) ON CONFLICT(event_number) DO UPDATE SET revision=excluded.revision,updated_at=excluded.updated_at;`,
    // The activation changes nothing when a row is missing. Say so.
    guardStatement(
      input.eventNumber,
      activeCondition(input.eventNumber, input.revision),
      "the rows of this import are not complete, the earlier labels stay live",
    ),
  ];
  return { guard, rows, activation };
}

function analysisStatus(value: unknown, label: string): AnalysisStatus {
  if (value === "complete" || value === "partial" || value === "insufficient")
    return value;
  fail(`${label} is invalid.`);
}

function boundedConfidence(value: unknown, label: string): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 1
  )
    fail(`${label} must be a number from 0 to 1.`);
  return value;
}

function nonnegativeInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0)
    fail(`${label} must be a nonnegative integer.`);
  return Number(value);
}

function positiveInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || Number(value) <= 0)
    fail(`${label} must be a positive integer.`);
  return Number(value);
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0)
    fail(`${label} must be a nonempty string.`);
  return value;
}

const valueFlags = [
  "--archive",
  "--extracted",
  "--production-snapshot",
  "--live-state",
  "--left-out",
  "--never-show",
  "--event-number",
  "--imported-at",
  "--output",
  "--allow-removed",
];
const switches = [
  "--print-live-query",
  "--allow-older",
  "--allow-earlier-crawl",
  "--allow-unknown-age",
  "--write",
];

export type ShinagakiAnalysisImportCommand =
  | { action: "print-live-query"; eventNumber: number }
  | {
      action: "prepare";
      options: ShinagakiAnalysisImportOptions;
      /** Set only with --write; without it the command writes nothing. */
      outputPath?: string;
    };

export function parseShinagakiAnalysisImportArguments(
  arguments_: string[],
): ShinagakiAnalysisImportCommand {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let index = 0; index < arguments_.length; index += 1) {
    const key = arguments_[index]!;
    if (switches.includes(key)) {
      flags.add(key);
    } else if (valueFlags.includes(key)) {
      const value = arguments_[(index += 1)];
      if (!value || value.startsWith("--")) fail(`${key} needs a value.`);
      values.set(key, value);
    } else {
      fail(`Unknown argument ${key}.`);
    }
  }
  // An import replaces every analysis of its event, so the event is never
  // guessed: a forgotten flag must not put another event's posts on C108.
  const eventNumber = values.get("--event-number");
  if (!eventNumber) fail("--event-number is required.");
  if (flags.has("--print-live-query"))
    return { action: "print-live-query", eventNumber: Number(eventNumber) };
  const archivePath = values.get("--archive");
  const extractedDirectory = values.get("--extracted");
  const productionSnapshotPath = values.get("--production-snapshot");
  const liveStatePath = values.get("--live-state");
  const leftOutPath = values.get("--left-out");
  const neverShowPath = values.get("--never-show");
  const outputPath = values.get("--output");
  if (
    !archivePath ||
    !extractedDirectory ||
    !productionSnapshotPath ||
    !liveStatePath ||
    !leftOutPath ||
    !neverShowPath
  ) {
    fail(
      "--archive, --extracted, --production-snapshot, --live-state, --left-out, --never-show, and --event-number are required.",
    );
  }
  const allowRemoved = values.get("--allow-removed");
  if (allowRemoved !== undefined && !/^[1-9][0-9]*$/.test(allowRemoved))
    fail("--allow-removed needs the number of posts that lose their label.");
  if (flags.has("--write") && !outputPath) fail("--write needs --output.");
  return {
    action: "prepare",
    options: {
      archivePath,
      extractedDirectory,
      productionSnapshotPath,
      liveStatePath,
      leftOutPath,
      neverShowPath,
      eventNumber: Number(eventNumber),
      allowOlder: flags.has("--allow-older"),
      allowEarlierCrawl: flags.has("--allow-earlier-crawl"),
      allowUnknownAge: flags.has("--allow-unknown-age"),
      ...(allowRemoved === undefined
        ? {}
        : { allowRemoved: Number(allowRemoved) }),
      ...(values.has("--imported-at")
        ? { importedAt: Number(values.get("--imported-at")) }
        : {}),
    },
    ...(flags.has("--write") && outputPath ? { outputPath } : {}),
  };
}

async function main(): Promise<void> {
  const command = parseShinagakiAnalysisImportArguments(process.argv.slice(2));
  if (command.action === "print-live-query") {
    process.stdout.write(`${liveStateQuery(command.eventNumber)}\n`);
    return;
  }
  const plan = await planShinagakiAnalysisImport(command.options);
  process.stdout.write(`${describeShinagakiAnalysisImport(plan)}\n`);
  if (plan.refusal !== undefined) fail(plan.refusal);
  if (command.outputPath === undefined) {
    process.stdout.write(
      "Dry run: no file was written. Add --write --output <new directory> to write the import and its way back.\n",
    );
    return;
  }
  const { partPaths, wayBackPath } = await writeShinagakiAnalysisImport(
    plan,
    command.outputPath,
  );
  process.stdout.write(
    `${JSON.stringify(plan.summary, null, 2)}\nRun in this order, and stop at the first error:\n${partPaths.join("\n")}\nWay back:\n${wayBackPath}\n`,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    await main();
  } catch (error) {
    // The message is for the operator; a stack hides it.
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
