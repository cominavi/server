// What a target database serves now, and what an import would change in it.
//
// `pnpm shinagaki:prepare` never opens a database. The operator reads the
// target with `liveStateQuery` and hands over the answer of wrangler, so the
// tool cannot write by mistake and the checks run on the rows that count.

import { createHash } from "node:crypto";

export interface LabelPrices {
  /** Item (product or set, by its printed name) to its prices, sorted. */
  [item: string]: (number | null)[];
}

export interface ComparableLabel {
  postID: string;
  wcID: number;
  model: string;
  resultSHA256: string;
  /** Unix milliseconds at which the model made the label; null: not stated. */
  labeledAt: number | null;
  prices: LabelPrices;
}

export interface CrawlSnapshot {
  generation: number;
  catalogSHA256: string;
  /** The catalog with that source; null when the target has none. */
  catalogVersion: string | null;
}

export interface LiveState {
  eventNumber: number;
  catalogVersion: string;
  catalogSHA256: string;
  activeCrawlGeneration: number | null;
  crawls: Map<string, CrawlSnapshot>;
  activeImport: {
    revision: string;
    updatedAt: number;
    crawlGeneration: number;
    recordCount: number;
  } | null;
  labels: Map<string, ComparableLabel>;
}

export interface PriceChange {
  postID: string;
  item: string;
  from: (number | null)[];
  to: (number | null)[];
}

export interface LabelChanges {
  added: string[];
  replaced: string[];
  removed: string[];
  unchanged: string[];
  /** Replaced posts whose label comes from another model than the live one. */
  otherModel: string[];
  /** How many of those labels are older than the live one. */
  olderOtherModel: number;
  /** Replaced posts of the same model whose live label is newer. */
  older: string[];
  /** The same, but one of the two labels does not state its time. */
  unknownAge: string[];
  priceChanges: PriceChange[];
  /** Items of replaced posts that only one of the two labels has. */
  itemsAdded: number;
  itemsRemoved: number;
}

const digestPattern = /^[0-9a-f]{64}$/;
const catalogVersionPattern = /^[A-Za-z0-9._-]{1,128}$/;

/**
 * One read-only statement, so that all rows are from one moment. Each cell is
 * JSON: a D1 answer with the complete labels would be tens of megabytes.
 */
export function liveStateQuery(eventNumber: number): string {
  const event = validEvent(eventNumber);
  const items = (key: "products" | "offers") =>
    `json((SELECT json_group_array(json_array(json_extract(item.value,'$.name_original'),json_extract(item.value,'$.id'),json_extract(item.value,'$.price_jpy'))) FROM json_each(record.result_json,'$.${key}') AS item WHERE item.type='object'))`;
  return [
    `SELECT 'target' AS kind, json_object('eventNumber',event.comiket_no,'catalogVersion',event.active_version_id,'catalogSHA256',catalog.source_main_sha256,'activeCrawlGeneration',crawl.generation,'importRevision',head.revision,'importUpdatedAt',head.updated_at,'importCrawlGeneration',version.source_snapshot_generation,'importRecordCount',version.record_count) AS value`,
    `FROM catalog_events AS event`,
    `LEFT JOIN catalog_versions AS catalog ON catalog.id=event.active_version_id`,
    `LEFT JOIN crawler_snapshot_heads AS crawl ON crawl.event_number=event.comiket_no`,
    `LEFT JOIN shinagaki_analysis_heads AS head ON head.event_number=event.comiket_no`,
    `LEFT JOIN shinagaki_analysis_versions AS version ON version.event_number=head.event_number AND version.revision=head.revision`,
    `WHERE event.comiket_no=${event}`,
    `UNION ALL SELECT 'crawl', json_array(crawl.revision,crawl.generation,crawl.catalog_payload_sha256,(SELECT catalog.id FROM catalog_versions AS catalog WHERE catalog.comiket_no=crawl.event_number AND catalog.source_main_sha256=crawl.catalog_payload_sha256 ORDER BY catalog.published_at DESC LIMIT 1))`,
    `FROM crawler_snapshot_versions AS crawl WHERE crawl.event_number=${event}`,
    `UNION ALL SELECT 'label', json_array(record.post_id,record.wc_id,record.model,record.result_sha256,json_extract(record.result_json,'$.labeling.labeled_at'),${items("products")},${items("offers")})`,
    `FROM shinagaki_analysis_heads AS head JOIN shinagaki_analysis_records AS record ON record.event_number=head.event_number AND record.revision=head.revision`,
    `WHERE head.event_number=${event}`,
  ].join(" ");
}

/** Reads the output of `wrangler d1 execute --json --command <liveStateQuery>`. */
export function parseLiveState(contents: string): LiveState {
  const rows = wranglerRows(contents);
  const targets = rows.filter((row) => row.kind === "target");
  if (targets.length !== 1)
    fail(
      "The live state has no row for the event: the target has no such catalog, or the file is not the answer to the live query.",
    );
  const target = recordOf(targets[0]!.value, "target");
  const eventNumber = integerOf(target.eventNumber, "event number");
  if (
    typeof target.catalogVersion !== "string" ||
    !catalogVersionPattern.test(target.catalogVersion)
  )
    fail(`The target has no published catalog for C${eventNumber}.`);
  const crawls = new Map<string, CrawlSnapshot>();
  const labels = new Map<string, ComparableLabel>();
  for (const row of rows) {
    if (row.kind === "crawl") {
      const [revision, generation, catalogSHA256, catalogVersion] = listOf(
        row.value,
        "crawl",
      );
      crawls.set(digestOf(revision, "crawl revision"), {
        generation: integerOf(generation, "crawl generation"),
        catalogSHA256: digestOf(catalogSHA256, "crawl catalog"),
        catalogVersion:
          typeof catalogVersion === "string" ? catalogVersion : null,
      });
    } else if (row.kind === "label") {
      const [postID, wcID, model, sha, labeledAt, products, offers] = listOf(
        row.value,
        "label",
      );
      labels.set(String(postID), {
        postID: String(postID),
        wcID: integerOf(wcID, "label WCID"),
        model: String(model),
        resultSHA256: digestOf(sha, "label digest"),
        labeledAt: parseLabelTime(labeledAt, `live label ${String(postID)}`),
        prices: labelPrices(
          listOf(products, "label products"),
          listOf(offers, "label offers"),
        ),
      });
    } else if (row.kind !== "target")
      fail("The live state has a row that the live query does not return.");
  }
  const activeImport =
    target.importRevision === null
      ? null
      : {
          revision: digestOf(target.importRevision, "import revision"),
          updatedAt: integerOf(target.importUpdatedAt, "import time"),
          crawlGeneration: integerOf(
            target.importCrawlGeneration,
            "import crawl generation",
          ),
          recordCount: integerOf(target.importRecordCount, "import size"),
        };
  if (labels.size !== (activeImport?.recordCount ?? 0))
    fail(
      `The live state has ${labels.size} labels, but the live import has ${activeImport?.recordCount ?? 0}. Read it again.`,
    );
  return {
    eventNumber,
    catalogVersion: target.catalogVersion,
    catalogSHA256: digestOf(target.catalogSHA256, "active catalog"),
    activeCrawlGeneration:
      target.activeCrawlGeneration === null
        ? null
        : integerOf(target.activeCrawlGeneration, "active crawl generation"),
    crawls,
    activeImport,
    labels,
  };
}

/** The label of a package in the form that the live query returns. */
export function comparableLabel(input: {
  postID: string;
  wcID: number;
  model: string;
  resultSHA256: string;
  result: Record<string, unknown>;
}): ComparableLabel {
  const { result, ...label } = input;
  const labeling = isRecord(result.labeling) ? result.labeling : {};
  const items = (value: unknown) =>
    (Array.isArray(value) ? value : [])
      .filter(isRecord)
      .map((item) => [item.name_original, item.id, item.price_jpy]);
  return {
    ...label,
    labeledAt: parseLabelTime(labeling.labeled_at, `label ${label.postID}`),
    prices: labelPrices(items(result.products), items(result.offers)),
  };
}

export function compareLabels(
  live: Map<string, ComparableLabel>,
  next: ComparableLabel[],
): LabelChanges {
  const changes: LabelChanges = {
    added: [],
    replaced: [],
    removed: [],
    unchanged: [],
    otherModel: [],
    olderOtherModel: 0,
    older: [],
    unknownAge: [],
    priceChanges: [],
    itemsAdded: 0,
    itemsRemoved: 0,
  };
  const nextIDs = new Set(next.map((label) => label.postID));
  changes.removed = [...live.keys()].filter((postID) => !nextIDs.has(postID));
  for (const label of next) {
    const { postID } = label;
    const present = live.get(postID);
    if (!present) {
      changes.added.push(postID);
      continue;
    }
    const sameModel = present.model === label.model;
    if (
      sameModel &&
      present.resultSHA256 === label.resultSHA256 &&
      present.wcID === label.wcID
    ) {
      changes.unchanged.push(postID);
      continue;
    }
    changes.replaced.push(postID);
    const older =
      present.labeledAt !== null &&
      label.labeledAt !== null &&
      label.labeledAt < present.labeledAt;
    if (!sameModel) {
      changes.otherModel.push(postID);
      if (older) changes.olderOtherModel += 1;
    } else if (present.resultSHA256 !== label.resultSHA256) {
      if (present.labeledAt === null || label.labeledAt === null)
        changes.unknownAge.push(postID);
      else if (older) changes.older.push(postID);
    }
    for (const item of new Set([
      ...Object.keys(present.prices),
      ...Object.keys(label.prices),
    ])) {
      // A name can repeat (variants), so equal prices cancel each other first.
      const from = without(present.prices[item], label.prices[item]);
      const to = without(label.prices[item], present.prices[item]);
      if (from.length > 0 && to.length > 0)
        changes.priceChanges.push({ postID, item, from, to });
      changes.itemsAdded += Math.max(0, to.length - from.length);
      changes.itemsRemoved += Math.max(0, from.length - to.length);
    }
  }
  return changes;
}

function without(
  prices: (number | null)[] = [],
  others: (number | null)[] = [],
): (number | null)[] {
  const rest = [...others];
  return prices.filter((price) => {
    const index = rest.indexOf(price);
    if (index >= 0) rest.splice(index, 1);
    return index < 0;
  });
}

/**
 * Stops the SQL file unless the condition holds. SQLite can raise an error
 * outside a trigger only through a constraint, so the refused row breaks the
 * digest check of the heads table.
 */
export function guardStatement(
  eventNumber: number,
  condition: string,
  reason: string,
): string {
  return `INSERT INTO shinagaki_analysis_heads (event_number,revision,updated_at) SELECT ${validEvent(eventNumber)},${quote(`REFUSED: ${reason}`)},0 WHERE NOT (${condition});`;
}

/** True while the target is as it was checked, also after this import. */
export function importCondition(
  live: LiveState,
  revision: string,
  importedAt: number,
): string {
  return `(SELECT active_version_id FROM catalog_events WHERE comiket_no=${live.eventNumber}) IS ${quote(live.catalogVersion)} AND ${headIsOneOf(live, revision, importedAt)}`;
}

export function activeCondition(eventNumber: number, revision: string): string {
  return `(SELECT revision FROM shinagaki_analysis_heads WHERE event_number=${eventNumber}) IS ${quote(revision)}`;
}

/**
 * The SQL that makes the present labels live again. An import never changes or
 * deletes the rows of another import, so moving the head back restores them.
 */
export function wayBackSQL(
  live: LiveState,
  revision: string,
  importedAt: number,
): string {
  const { eventNumber, activeImport } = live;
  const lines = [
    `-- Way back from Shinagaki analysis ${revision} for C${eventNumber}.`,
    activeImport
      ? `-- Makes ${activeImport.revision} (${activeImport.recordCount} labels) live again.`
      : `-- C${eventNumber} had no labels before that import: this removes all of them from the API.`,
    guardStatement(
      eventNumber,
      headIsOneOf(live, revision, importedAt),
      "another import is live",
    ),
  ];
  if (activeImport) {
    lines.push(
      guardStatement(
        eventNumber,
        `(SELECT COUNT(*) FROM shinagaki_analysis_records WHERE event_number=${eventNumber} AND revision=${quote(activeImport.revision)})=${activeImport.recordCount}`,
        "the earlier labels are not complete",
      ),
      `UPDATE shinagaki_analysis_heads SET revision=${quote(activeImport.revision)},updated_at=${activeImport.updatedAt} WHERE event_number=${eventNumber} AND revision=${quote(revision)};`,
    );
  } else {
    lines.push(
      `DELETE FROM shinagaki_analysis_heads WHERE event_number=${eventNumber} AND revision=${quote(revision)};`,
    );
  }
  return `${lines.join("\n")}\n`;
}

/**
 * The time belongs to the check: the same package can go live a second time
 * after another import, and then an old file must not act on it.
 */
function headIsOneOf(
  live: LiveState,
  revision: string,
  importedAt: number,
): string {
  const { eventNumber, activeImport } = live;
  const head = `(SELECT revision || ' ' || updated_at FROM shinagaki_analysis_heads WHERE event_number=${eventNumber})`;
  const present = activeImport
    ? quote(`${activeImport.revision} ${activeImport.updatedAt}`)
    : "NULL";
  return `(${head} IS ${present} OR ${head} IS ${quote(`${revision} ${importedAt}`)})`;
}

function labelPrices(products: unknown[], offers: unknown[]): LabelPrices {
  const prices: LabelPrices = {};
  for (const [kind, items] of [
    ["item", products],
    ["set", offers],
  ] as const) {
    for (const item of items) {
      const [name, id, price] = listOf(item, "label item");
      // The ids are numbered again by each reading; the printed name stays.
      // The kind in front keeps a name like `__proto__` an ordinary key.
      const key = `${kind} ${typeof name === "string" && name.trim() ? name.trim() : `#${String(id)}`}`;
      (prices[key] ??= []).push(typeof price === "number" ? price : null);
    }
  }
  for (const list of Object.values(prices))
    list.sort((left, right) => (left ?? -1) - (right ?? -1));
  return prices;
}

function parseLabelTime(value: unknown, label: string): number | null {
  if (value === undefined || value === null) return null;
  const time =
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    )
      ? Date.parse(value)
      : Number.NaN;
  if (Number.isNaN(time))
    fail(`The labeled_at of ${label} is not an RFC 3339 time.`);
  return time;
}

function wranglerRows(contents: string): { kind: unknown; value: unknown }[] {
  let answer: unknown;
  try {
    answer = JSON.parse(contents);
  } catch {
    fail("The live state is not valid JSON; use wrangler with --json.");
  }
  if (
    !Array.isArray(answer) ||
    answer.length !== 1 ||
    !isRecord(answer[0]) ||
    answer[0].success !== true ||
    !Array.isArray(answer[0].results)
  )
    fail(
      "The live state is not the answer of one successful wrangler d1 execute --json --command.",
    );
  return answer[0].results.map((row: unknown) => {
    if (!isRecord(row) || typeof row.value !== "string")
      fail("The live state has a row that the live query does not return.");
    return { kind: row.kind, value: JSON.parse(row.value) as unknown };
  });
}

function recordOf(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) fail(`The ${label} of the live state is invalid.`);
  return value;
}

function listOf(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) fail(`The ${label} of the live state is invalid.`);
  return value;
}

function integerOf(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0)
    fail(`The ${label} of the live state is invalid.`);
  return Number(value);
}

function digestOf(value: unknown, label: string): string {
  if (typeof value !== "string" || !digestPattern.test(value))
    fail(`The ${label} of the live state is invalid.`);
  return value;
}

export function validEvent(eventNumber: number): number {
  if (
    !Number.isSafeInteger(eventNumber) ||
    eventNumber < 1 ||
    eventNumber > 10_000
  )
    fail("Event number must be an integer from 1 to 10000.");
  return eventNumber;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

export function quote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

export function fail(message: string): never {
  throw new Error(message);
}
