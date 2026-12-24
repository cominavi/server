import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";

import {
  describeShinagakiAnalysisImport,
  parseLeftOut,
  parseNeverShow,
  parseShinagakiAnalysisImportArguments,
  planShinagakiAnalysisImport,
  type ShinagakiAnalysisImportPlan,
  writeShinagakiAnalysisImport,
} from "../tools/prepare-shinagaki-analysis-import";
import {
  liveStateQuery,
  parseLiveState,
} from "../tools/shinagaki-analysis-live";
import {
  addCatalog,
  addCrawl,
  type FixtureLabel,
  type FixtureUpdate,
  shinagakiImportSchema,
  writeLiveState,
  writePackage,
} from "./shinagaki-import-fixture";

const catalogVersion = "c109-v1-f1ade699491aed7f7c6b61aa";
const catalogSHA256 = "9".repeat(64);
const crawl = "a".repeat(64);

test("Shinagaki analysis import binds raw results to production WCIDs and activates only a complete version", async (t) => {
  const target = fixture(t);
  const labels = [
    label("101", { wcIDs: [9001], products: [700, 800], offers: [1200] }),
    label("102", {
      wcIDs: [9002],
      handle: "Beta",
      status: "partial",
      confidence: 0.84,
      products: [500],
      offers: [600, 900],
      conflicts: 1,
    }),
  ];
  const plan = await target.plan(labels);
  const { summary } = plan;
  assert.equal(summary.recordCount, 2);
  assert.equal(summary.completeCount, 1);
  assert.equal(summary.partialCount, 1);
  assert.equal(summary.insufficientCount, 0);
  assert.equal(summary.productCount, 3);
  assert.equal(summary.offerCount, 3);
  assert.equal(summary.conflictRecordCount, 1);
  assert.equal(summary.conflictCount, 1);
  assert.deepEqual(summary.models, { "claude-fixture": 2 });
  assert.equal(summary.sourceSnapshotRevision, crawl);
  assert.match(summary.revision, /^[0-9a-f]{64}$/);
  assert.ok(summary.maximumStatementBytes < 100_000);

  const { database } = target;
  database.exec(plan.importParts.join(""));
  database.exec(plan.importParts.join(""));
  assert.deepEqual(
    rows(
      database,
      `SELECT event_number, revision, record_count, product_count, offer_count,
              conflict_record_count, conflict_count
       FROM shinagaki_analysis_versions`,
    ),
    [
      {
        event_number: 109,
        revision: summary.revision,
        record_count: 2,
        product_count: 3,
        offer_count: 3,
        conflict_record_count: 1,
        conflict_count: 1,
      },
    ],
  );
  assert.deepEqual(
    rows(
      database,
      `SELECT post_id, wc_id, author_handle, model, status, product_count,
              offer_count, conflict_count, json_valid(result_json) AS valid
       FROM shinagaki_analysis_records ORDER BY post_id`,
    ),
    [
      {
        post_id: "101",
        wc_id: 9001,
        author_handle: "Alpha",
        model: "claude-fixture",
        status: "complete",
        product_count: 2,
        offer_count: 1,
        conflict_count: 0,
        valid: 1,
      },
      {
        post_id: "102",
        wc_id: 9002,
        author_handle: "Beta",
        model: "claude-fixture",
        status: "partial",
        product_count: 1,
        offer_count: 2,
        conflict_count: 1,
        valid: 1,
      },
    ],
  );
  assert.equal(target.head(), summary.revision);
  assert.deepEqual(rows(database, "PRAGMA foreign_key_check"), []);

  // A file that lost a row on the way never becomes active.
  const second = fixture(t);
  const partial = (await second.plan(labels)).importParts
    .join("")
    .split("\n")
    .filter((line) => !line.includes(",'102',"))
    .join("\n");
  assert.throws(() => second.database.exec(partial), /constraint failed/);
  assert.equal(second.head(), undefined);
});

test("a package for another event or catalog is refused, and the error names both", async (t) => {
  const target = fixture(t);
  const labels = [label("101")];

  await assert.rejects(
    target.plan(labels, { manifest: { event_number: 108 } }),
    (error: Error) =>
      error.message.includes("The package is for C108") &&
      error.message.includes(`C109 with catalog ${catalogVersion}`),
  );
  await assert.rejects(
    target.plan(labels, { eventNumber: 108, manifest: { event_number: 108 } }),
    (error: Error) =>
      error.message.includes("--event-number is C108") &&
      error.message.includes(`C109 with catalog ${catalogVersion}`),
  );

  // The package judged the labels against another snapshot than the file that
  // files them: circle 42 there can be circle 77 here.
  const other = "b".repeat(64);
  addCrawl(target.database, 109, other, 2, catalogSHA256);
  await assert.rejects(
    target.plan(labels, { manifest: { source_snapshot_revision: other } }),
    (error: Error) =>
      error.message.includes(other) &&
      error.message.includes(crawl) &&
      error.message.includes(catalogVersion),
  );

  // A crawl that the target never published.
  await assert.rejects(
    target.plan(labels, { snapshotRevision: "c".repeat(64) }),
    (error: Error) =>
      error.message.includes("c".repeat(64)) &&
      error.message.includes("a catalog that the target does not know") &&
      error.message.includes(catalogVersion),
  );
  await assert.rejects(
    target.plan(labels, { snapshotGeneration: 99 }),
    /states crawl 99, but the target has this snapshot as crawl 1/,
  );

  // The catalog of the event was replaced after the package was made.
  addCatalog(target.database, 109, "c109-v2-new", "8".repeat(64), [9001]);
  await assert.rejects(
    target.plan(labels),
    (error: Error) =>
      error.message.includes(`(catalog ${catalogVersion})`) &&
      error.message.includes("C109 with catalog c109-v2-new"),
  );
});

test("a package needs its manifest, and the manifest must fit the labels", async (t) => {
  const target = fixture(t);
  await assert.rejects(
    target.plan([label("101")], { manifest: { packaged_count: 2 } }),
    /states 2 labels, but output\/results has 1/,
  );
  const options = target.package([label("101")]);
  rmSync(join(options.extractedDirectory, "manifest.json"));
  await assert.rejects(
    planShinagakiAnalysisImport({
      ...options,
      liveStatePath: target.liveState(),
    }),
    /no readable manifest\.json/,
  );
});

test("a label older than the live label of the same post and model needs --allow-older", async (t) => {
  const target = fixture(t);
  const at = (hour: number) => `2026-12-24T${hour}:00:00Z`;
  target.database.exec(
    (
      await target.plan([
        label("101", { labeledAt: at(12), products: [500] }),
        label("102", { labeledAt: at(12), products: [500] }),
        label("103", { labeledAt: at(12), products: [500] }),
        label("104", { labeledAt: at(12), products: [500] }),
        label("105", { products: [500] }),
      ])
    ).importParts.join(""),
  );
  const live = target.head();
  const next = [
    label("101", { labeledAt: at(11), products: [900] }),
    // The same instant in another time zone is not older.
    label("102", {
      labeledAt: "2026-12-24T21:00:00+09:00",
      products: [900],
    }),
    label("103", { labeledAt: at(13), products: [900] }),
    // The rule is for one model: another reader can have read it earlier.
    label("104", { labeledAt: at(11), products: [900], model: "other" }),
    label("105", { products: [500] }),
  ];

  const refused = await target.plan(next);
  assert.deepEqual(refused.changes.older, ["101"]);
  assert.deepEqual(refused.changes.unknownAge, []);
  assert.deepEqual(refused.changes.otherModel, ["104"]);
  assert.equal(refused.changes.olderOtherModel, 1);
  assert.match(refused.refusal ?? "", /1 labels are older/);
  assert.match(refused.refusal ?? "", /--allow-older/);
  // The flag for another risk does not help.
  assert.match(
    (await target.plan(next, { allowUnknownAge: true, allowRemoved: 1 }))
      .refusal ?? "",
    /--allow-older/,
  );
  const output = join(target.directory, "refused");
  await assert.rejects(writeShinagakiAnalysisImport(refused, output), /older/);
  assert.deepEqual(outputs(target.directory), []);
  assert.equal(target.head(), live);

  const allowed = await target.plan(next, { allowOlder: true });
  assert.equal(allowed.refusal, undefined);
  assert.deepEqual(allowed.changes.older, ["101"]);
  target.database.exec(allowed.importParts.join(""));
  assert.equal(target.head(), allowed.summary.revision);

  // Without a time on both sides, the tool does not guess.
  const unknown = await target.plan([
    ...next.slice(0, 4),
    label("105", { labeledAt: at(13), products: [900] }),
  ]);
  assert.deepEqual(unknown.changes.older, []);
  assert.deepEqual(unknown.changes.unknownAge, ["105"]);
  assert.match(unknown.refusal ?? "", /cannot tell which one is newer/);
  const unknownLabels = [
    ...next.slice(0, 4),
    label("105", { labeledAt: at(13), products: [900] }),
  ];
  assert.match(
    (await target.plan(unknownLabels, { allowOlder: true })).refusal ?? "",
    /--allow-unknown-age/,
  );
  assert.equal(
    (await target.plan(unknownLabels, { allowUnknownAge: true })).refusal,
    undefined,
  );

  await assert.rejects(
    target.plan([label("101", { labeledAt: "yesterday" })]),
    /labeled_at of label 101/,
  );
});

test("a package from an earlier crawl than the live labels needs its own flag", async (t) => {
  const target = fixture(t);
  const newer = "b".repeat(64);
  addCrawl(target.database, 109, newer, 2, catalogSHA256);
  target.database.exec(
    (
      await target.plan([label("101"), label("102")], {
        snapshotRevision: newer,
        snapshotGeneration: 2,
      })
    ).importParts.join(""),
  );
  // The labels are equal, so only the crawl shows that this package is old.
  const labels = [label("101"), label("102")];
  const old = await target.plan(labels);
  assert.deepEqual(old.changes.unchanged, ["101", "102"]);
  assert.match(
    old.refusal ?? "",
    /from crawl 1, the live labels are from crawl 2/,
  );
  // The report still says so when the flag permits it.
  addCrawl(target.database, 109, "c".repeat(64), 3, catalogSHA256);
  assert.match(
    (await target.plan(labels, { allowOlder: true, allowUnknownAge: true }))
      .refusal ?? "",
    /--allow-earlier-crawl/,
  );
  const permitted = await target.plan(labels, { allowEarlierCrawl: true });
  assert.equal(permitted.refusal, undefined);
  const report = describeShinagakiAnalysisImport(permitted);
  assert.match(
    report,
    /PERMITTED \(--allow-earlier-crawl\): .*crawl 1.*crawl 2/,
  );
  assert.match(report, /package is from crawl 1, the target serves crawl 3/);
  assert.match(report, /Live labels: 2 posts from crawl 2,/);
});

test("a package that takes labels away needs their exact number", async (t) => {
  const target = fixture(t);
  const labels = [label("101"), label("102"), label("103")];
  target.database.exec((await target.plan(labels)).importParts.join(""));
  // An old package of the same crawl: equal labels, but fewer.
  const plan = (allowRemoved?: number) =>
    target.plan(
      [label("101")],
      allowRemoved === undefined
        ? { allowOlder: true, allowUnknownAge: true }
        : { allowRemoved },
    );
  for (const refused of [await plan(), await plan(1), await plan(3)]) {
    assert.deepEqual(refused.changes.removed, ["102", "103"]);
    assert.match(refused.refusal ?? "", /2 posts lose .*--allow-removed 2/);
  }
  assert.equal((await plan(2)).refusal, undefined);
});

test("the report counts what an import changes before a file exists", async (t) => {
  const target = fixture(t);
  const first = await target.plan([
    label("101", { products: [500] }),
    label("102", { products: [500, 700], offers: [1000], model: "text" }),
    label("103", { products: [500] }),
  ]);
  assert.match(describeShinagakiAnalysisImport(first), /Live labels: none/);
  assert.deepEqual(first.changes.added, ["101", "102", "103"]);
  target.database.exec(first.importParts.join(""));

  const plan = await target.plan([
    label("101", { products: [500] }),
    // The first price changes, the second is not sure any more, the set stays,
    // and one item is new.
    label("102", { products: [600, null, 300], offers: [1000] }),
    label("104", { products: [500] }),
  ]);
  assert.deepEqual(plan.changes, {
    added: ["104"],
    replaced: ["102"],
    removed: ["103"],
    unchanged: ["101"],
    otherModel: ["102"],
    olderOtherModel: 0,
    older: [],
    unknownAge: [],
    priceChanges: [
      { postID: "102", item: "item 本1", from: [500], to: [600] },
      { postID: "102", item: "item 本2", from: [700], to: [null] },
    ],
    itemsAdded: 1,
    itemsRemoved: 0,
  });
  const report = describeShinagakiAnalysisImport(plan);
  for (const line of [
    `Target: C109, catalog ${catalogVersion}`,
    `Live labels: 3 posts from crawl 1, import ${first.summary.revision}`,
    "  new        1",
    "  replaced   1 (1 by a label of another model)",
    "  removed    1",
    "  unchanged  1",
    "Prices changed: 2 items in 1 posts",
    '  102 "item 本1": 500 -> 600',
    '  102 "item 本2": 700 -> no price',
    "REFUSED (--allow-removed 1): 1 posts lose their label",
    "Removed posts:",
    "  103",
  ])
    assert.ok(report.split("\n").includes(line), `${line}\n---\n${report}`);
  assert.deepEqual(outputs(target.directory), []);

  // The same package again is no import.
  target.database.exec(plan.importParts.join(""));
  const again = await target.plan([
    label("101", { products: [500] }),
    label("102", { products: [600, null, 300], offers: [1000] }),
    label("104", { products: [500] }),
  ]);
  assert.match(again.refusal ?? "", /live already/);
});

test("a post that moved to another circle is replaced, not unchanged", async (t) => {
  const target = fixture(t);
  target.database.exec(
    (await target.plan([label("101")])).importParts.join(""),
  );
  const moved = await target.plan([label("101", { wcIDs: [9002] })]);
  assert.deepEqual(moved.changes.replaced, ["101"]);
  // The label itself is the same, so its age does not matter.
  assert.deepEqual(moved.changes.unknownAge, []);
  assert.equal(moved.refusal, undefined);
});

test("items are compared by their printed name, also when a name repeats", async (t) => {
  const target = fixture(t);
  const named = (items: [string | null, number | null][]) => ({
    items: items.map(([name, price], index) => ({
      id: `product_00${index + 1}`,
      name_original: name,
      price_jpy: price,
    })),
  });
  target.database.exec(
    (
      await target.plan([
        label("101", {
          model: "text",
          ...named([
            ["新刊", 500],
            ["グッズ", 300],
            ["グッズ", 800],
            ["__proto__", 100],
            [null, 50],
          ]),
        }),
      ])
    ).importParts.join(""),
  );
  // Another order and other ids; one of the two prices of a repeated name.
  const { changes } = await target.plan([
    label("101", {
      ...named([
        ["グッズ", 800],
        ["グッズ", 400],
        [" 新刊 ", 500],
        [null, 50],
        ["__proto__", 200],
      ]),
    }),
  ]);
  assert.deepEqual(changes.priceChanges, [
    { postID: "101", item: "item グッズ", from: [300], to: [400] },
    { postID: "101", item: "item __proto__", from: [100], to: [200] },
  ]);
  // The item without a name got another id, so it is not the same item.
  assert.equal(changes.itemsAdded, 1);
  assert.equal(changes.itemsRemoved, 1);

  // One more variant with the same name is a new item, not a new price.
  const variants = await target.plan([
    label("101", {
      ...named([
        ["新刊", 500],
        ["新刊", 500],
        ["グッズ", 300],
        ["グッズ", 900],
        ["グッズ", 950],
        ["__proto__", 100],
      ]),
    }),
  ]);
  assert.deepEqual(variants.changes.priceChanges, [
    { postID: "101", item: "item グッズ", from: [800], to: [900, 950] },
  ]);
  assert.equal(variants.changes.itemsAdded, 2);
  assert.equal(variants.changes.itemsRemoved, 1);
  assert.match(
    describeShinagakiAnalysisImport(variants),
    /Prices changed: 1 items in 1 posts/,
  );
  const both = await target.plan([
    label("101", {
      ...named([
        ["グッズ", 301],
        ["グッズ", 801],
      ]),
    }),
  ]);
  assert.match(
    describeShinagakiAnalysisImport(both),
    /Prices changed: 2 items in 1 posts/,
  );
});

test("the way back restores the earlier labels, also when there were none", async (t) => {
  const target = fixture(t);
  const { database } = target;
  const live = () =>
    rows(
      database,
      `SELECT record.*, head.updated_at FROM shinagaki_analysis_heads AS head
       JOIN shinagaki_analysis_records AS record USING (event_number, revision)
       ORDER BY post_id`,
    );
  const first = await target.plan([label("101", { model: "text" })]);
  const firstFiles = await writeShinagakiAnalysisImport(
    first,
    join(target.directory, "first"),
  );
  assert.equal(
    firstFiles.wayBackPath,
    join(target.directory, "first/way-back/way-back.sql"),
  );
  database.exec(partsOf(firstFiles));
  const before = live();
  assert.equal(before.length, 1);

  const second = await target.plan([
    label("101", { products: [900] }),
    label("102"),
  ]);
  const secondFiles = await writeShinagakiAnalysisImport(
    second,
    join(target.directory, "second"),
  );
  database.exec(partsOf(secondFiles));
  assert.equal(live().length, 2);

  // The way back of the first import must not remove the second one.
  assert.throws(
    () => database.exec(readFileSync(firstFiles.wayBackPath, "utf8")),
    /constraint failed/,
  );
  assert.equal(live().length, 2);

  database.exec(readFileSync(secondFiles.wayBackPath, "utf8"));
  assert.deepEqual(live(), before);
  database.exec(readFileSync(secondFiles.wayBackPath, "utf8"));
  assert.deepEqual(live(), before);

  // The withdrawn import can go live again, and be withdrawn again.
  database.exec(partsOf(secondFiles));
  assert.equal(live().length, 2);
  database.exec(readFileSync(secondFiles.wayBackPath, "utf8"));
  database.exec(readFileSync(firstFiles.wayBackPath, "utf8"));
  assert.equal(target.head(), undefined);

  // The second import was checked against the first one, which is gone now.
  assert.throws(() => database.exec(partsOf(secondFiles)), /constraint failed/);
  assert.equal(target.head(), undefined);
});

test("an old file does not act on a later import of the same package", async (t) => {
  const target = fixture(t);
  const flags = { allowOlder: true, allowUnknownAge: true };
  const first = await target.plan([label("101")]);
  target.database.exec(first.importParts.join(""));
  const other = await target.plan([label("101", { products: [900] })], flags);
  target.database.exec(other.importParts.join(""));
  const again = await target.plan([label("101")], flags);
  assert.equal(again.summary.revision, first.summary.revision);
  target.database.exec(again.importParts.join(""));
  // The first way back leads to no labels at all.
  assert.throws(
    () => target.database.exec(first.wayBackSQL),
    /constraint failed/,
  );
  assert.equal(target.head(), again.summary.revision);
  target.database.exec(again.wayBackSQL);
  assert.equal(target.head(), other.summary.revision);
});

test("the way back refuses when the earlier labels are not complete", async (t) => {
  const target = fixture(t);
  const first = await target.plan([label("101", { model: "text" })]);
  target.database.exec(first.importParts.join(""));
  const second = await target.plan([label("101"), label("102")]);
  target.database.exec(second.importParts.join(""));
  target.database.exec(
    `DELETE FROM shinagaki_analysis_records WHERE revision = '${first.summary.revision}'`,
  );
  assert.throws(
    () => target.database.exec(second.wayBackSQL),
    /constraint failed/,
  );
  assert.equal(target.head(), second.summary.revision);
});

test("the SQL stops when the target changed after the check", async (t) => {
  const target = fixture(t);
  const { database } = target;
  const old = await target.plan([label("101", { products: [500] })]);
  const newer = await target.plan([label("101", { products: [900] })]);
  database.exec(newer.importParts.join(""));
  // An old SQL file after a newer import: the finding F5.
  assert.throws(
    () => database.exec(old.importParts.join("")),
    /constraint failed/,
  );
  assert.equal(target.head(), newer.summary.revision);
  assert.equal(
    rows(database, "SELECT * FROM shinagaki_analysis_versions").length,
    1,
  );

  // Another import becomes live while the rows of this one are written.
  const next = await target.plan(
    [label("101", { products: [700] }), label("102")],
    { allowUnknownAge: true },
  );
  const parts = next.importParts;
  database.exec(parts.slice(0, -1).join(""));
  database.exec("DELETE FROM shinagaki_analysis_heads");
  assert.throws(() => database.exec(parts.at(-1)!), /constraint failed/);
  assert.equal(target.head(), undefined);

  const replaced = fixture(t);
  const plan = await replaced.plan([label("101")]);
  addCatalog(replaced.database, 109, "c109-v2-new", "8".repeat(64), [9001]);
  assert.throws(
    () => replaced.database.exec(plan.importParts.join("")),
    /constraint/,
  );
  assert.equal(replaced.head(), undefined);
});

test("the import is written in small files that can run again", async (t) => {
  const target = fixture(t);
  const { database } = target;
  const labels = Array.from({ length: 30 }, (_, index) => {
    const large = label(String(101 + index), { products: [500] });
    large.result.evidence = "あ".repeat(27_000);
    return large;
  });
  const plan = await target.plan(labels);
  const directory = join(target.directory, "import");
  const files = await writeShinagakiAnalysisImport(plan, directory);
  assert.deepEqual(readdirSync(directory), [
    "part-01.sql",
    "part-02.sql",
    "part-03.sql",
    "part-04.sql",
    "way-back",
  ]);
  const parts = files.partPaths.map((path) => readFileSync(path, "utf8"));
  for (const part of parts) {
    assert.ok(Buffer.byteLength(part) <= 1_000_000);
    // Each file checks the target before it does anything.
    assert.match(part, /^INSERT INTO shinagaki_analysis_heads .*REFUSED/);
  }
  // The activation and its two guards are alone in the last file.
  assert.equal(parts.at(-1)!.trim().split("\n").length, 3);

  // The last file too early, or with a part missing: loud, and nothing is live.
  assert.throws(() => database.exec(parts.at(-1)!), /constraint failed/);
  database.exec(parts[0]!);
  database.exec(parts[2]!);
  assert.throws(() => database.exec(parts.at(-1)!), /constraint failed/);
  assert.equal(target.head(), undefined);
  // Every file can run a second time.
  for (const part of [...parts, ...parts]) database.exec(part);
  assert.equal(target.head(), plan.summary.revision);
  assert.equal(
    rows(database, "SELECT * FROM shinagaki_analysis_records").length,
    30,
  );
  // When the live labels change between two files, the next one stops.
  const next = await target.plan(labels.slice(1), { allowRemoved: 1 });
  database.exec(next.importParts[0]!);
  database.exec("UPDATE shinagaki_analysis_heads SET updated_at = 1");
  assert.throws(() => database.exec(next.importParts[1]!), /constraint failed/);
});

test("an import is never written into a directory that exists", async (t) => {
  const target = fixture(t);
  const plan = await target.plan([label("101")]);
  const directory = join(target.directory, "import");
  const { partPaths } = await writeShinagakiAnalysisImport(plan, directory);
  assert.equal(partPaths.length, 2);
  writeFileSync(partPaths[0]!, "kept");
  await assert.rejects(writeShinagakiAnalysisImport(plan, directory), /EEXIST/);
  assert.equal(readFileSync(partPaths[0]!, "utf8"), "kept");

  // A write error leaves no half set.
  const broken = [...plan.importParts, 1 as unknown as string];
  const other = join(target.directory, "broken");
  await assert.rejects(
    writeShinagakiAnalysisImport({ ...plan, importParts: broken }, other),
  );
  assert.equal(existsSync(other), false);
});

test("the media of a post do not matter for its label", async (t) => {
  const target = fixture(t);
  const labels = [label("101")];
  const plan = await target.plan(labels, { update: { media: [] } });
  assert.equal(plan.refusal, undefined);
  target.database.exec(plan.importParts.join(""));
  assert.equal(target.head(), plan.summary.revision);
  for (const update of [{ stateKind: "attendance" }, { confidence: "low" }])
    await assert.rejects(target.plan(labels, { update }), /post 101 is not a/);
  await assert.rejects(
    target.plan([label("101", { wcIDs: [] })]),
    /post 101 is not a/,
  );
});

test("the menu update alone decides the confidence and the circles", async (t) => {
  const target = fixture(t);
  const labels = [label("101", { wcIDs: [9002, 9001] })];
  const attendance = {
    updateKind: "attendance_attending",
    stateKind: "attendance",
    confidence: "medium",
  };
  const plan = (otherUpdates: PackageOverrides["otherUpdates"], update = {}) =>
    target.plan(labels, { otherUpdates, update });

  const cover = { updateKind: "cover_published", stateKind: "cover" };
  assert.equal((await plan([attendance, cover])).refusal, undefined);
  for (const wcIDs of [[9001], [9001, 9002, 9003], [9001, 9003], [9003]]) {
    const other = { ...attendance, wcIDs };
    for (const updates of [
      [attendance, other],
      [other, attendance],
    ])
      await assert.rejects(
        plan(updates),
        /post 101 has a menu and another update for different circles/,
      );
  }
  // The attendance cannot replace a menu, or make an uncertain one certain.
  for (const update of [
    { confidence: "medium" },
    { stateKind: "cover" },
    { updateKind: "cover_published" },
  ])
    await assert.rejects(
      plan([{ ...attendance, confidence: "high" }], update),
      /post 101 is not a/,
    );
  await assert.rejects(plan([{ confidence: "medium" }]), /post 101 is not a/);

  // Two menus: the label belongs to the first circle of both.
  const both = await target.plan([label("101", { wcIDs: [9002] })], {
    otherUpdates: [{ wcIDs: [9001] }, { ...attendance, wcIDs: [9001, 9002] }],
  });
  target.database.exec(both.importParts.join(""));
  assert.deepEqual(
    rows(target.database, "SELECT wc_id FROM shinagaki_analysis_records"),
    [{ wc_id: 9001 }],
  );
});

test("the live state must be a complete answer to the live query", async (t) => {
  const target = fixture(t);
  assert.throws(() => liveStateQuery(0), /Event number/);
  target.database.exec(
    (await target.plan([label("101"), label("102")])).importParts.join(""),
  );
  const answer = JSON.parse(readFileSync(target.liveState(), "utf8")) as [
    { results: { kind: string }[]; success: boolean },
  ];
  const parse = (results: unknown[], success = true) =>
    parseLiveState(JSON.stringify([{ results, success }]));
  const { results } = answer[0];
  assert.equal(parse(results).labels.size, 2);
  // Cut off, failed, empty, or the answer to something else.
  assert.throws(() => parse(results.slice(0, -1)), /has 1 labels.*has 2/);
  assert.throws(() => parse(results, false), /one successful wrangler/);
  assert.throws(() => parse([]), /no row for the event/);
  assert.throws(
    () => parse([...results, { kind: "other", value: "{}" }]),
    /does not return/,
  );
  assert.throws(() => parseLiveState("wrangler 4"), /not valid JSON/);
  // An event whose catalog is not published has nothing to file labels under.
  target.database.exec("UPDATE catalog_events SET active_version_id = NULL");
  assert.throws(
    () => parseLiveState(readFileSync(target.liveState(), "utf8")),
    /no published catalog for C109/,
  );
});

test("the import command never guesses the event and writes only with --write", () => {
  const paths = [
    "--archive",
    "a.tar",
    "--extracted",
    "x",
    "--production-snapshot",
    "s.json",
    "--live-state",
    "l.json",
    "--left-out",
    "h.txt",
    "--never-show",
    "n.txt",
    "--output",
    "o.sql",
  ];
  const event = ["--event-number", "109"];
  const parse = parseShinagakiAnalysisImportArguments;
  // An import replaces every analysis of its event; the default used to be 108.
  assert.throws(() => parse(paths), /--event-number/);
  assert.throws(() => parse(["--print-live-query"]), /--event-number/);
  assert.deepEqual(parse([...paths, ...event]), {
    action: "prepare",
    options: {
      archivePath: "a.tar",
      extractedDirectory: "x",
      productionSnapshotPath: "s.json",
      liveStatePath: "l.json",
      leftOutPath: "h.txt",
      neverShowPath: "n.txt",
      eventNumber: 109,
      allowOlder: false,
      allowEarlierCrawl: false,
      allowUnknownAge: false,
    },
  });
  const written = parse(["--write", ...paths, "--allow-older", ...event]);
  assert.ok(written.action === "prepare");
  assert.equal(written.outputPath, "o.sql");
  assert.equal(written.options.allowOlder, true);
  assert.equal(written.options.allowUnknownAge, false);
  assert.equal(written.options.allowEarlierCrawl, false);
  const earlier = parse([...paths, ...event, "--allow-earlier-crawl"]);
  assert.ok(earlier.action === "prepare");
  assert.equal(earlier.options.allowEarlierCrawl, true);
  const flagged = parse([
    ...paths,
    ...event,
    "--allow-unknown-age",
    "--allow-removed",
    "12",
  ]);
  assert.ok(flagged.action === "prepare");
  assert.equal(flagged.outputPath, undefined);
  assert.equal(flagged.options.allowOlder, false);
  assert.equal(flagged.options.allowUnknownAge, true);
  assert.equal(flagged.options.allowRemoved, 12);
  for (const count of ["all", "0", "1.5"])
    assert.throws(
      () => parse([...paths, ...event, "--allow-removed", count]),
      /number of posts/,
    );
  assert.deepEqual(parse(["--print-live-query", ...event]), {
    action: "print-live-query",
    eventNumber: 109,
  });
  assert.throws(
    () => parse([...paths.slice(0, 12), ...event, "--write"]),
    /--write needs --output/,
  );
  assert.throws(() => parse([...paths.slice(0, 6), ...event]), /--live-state/);
  // A forgotten list would show posts that somebody hid.
  assert.throws(
    () => parse([...paths.slice(0, 8), ...paths.slice(10), ...event]),
    /--left-out/,
  );
  assert.throws(() => parse([...paths.slice(0, 10), ...event]), /--never-show/);
  assert.throws(() => parse([...paths, ...event, "--allow-odler"]), /Unknown/);
  assert.throws(() => parse([...paths, "--event-number"]), /needs a value/);
  assert.throws(() => parse(["--output", "--write", ...event]), /needs a/);
});

test("a post of the left-out list is refused at the listed circle", async (t) => {
  const target = fixture(t);
  const labels = [label("101", { wcIDs: [9001, 9002] }), label("102")];
  const plan = (leftOut: string, allowOlder = false) =>
    target.plan(labels, { leftOut, allowOlder });

  const refused = await plan("# reason\n101 9002  # handle: wrong circle\n");
  assert.deepEqual(refused.hidden.leftOut, ["101"]);
  assert.match(
    refused.refusal ?? "",
    /still has 1 posts.*left-out list: 101\./,
  );
  await assert.rejects(
    writeShinagakiAnalysisImport(refused, join(target.directory, "x")),
    /left-out/,
  );
  // No flag permits it.
  assert.match((await plan("102 9001\n", true)).refusal ?? "", /left-out/);
  // The post stays at its right circle, and other posts are not concerned.
  const kept = await plan("101 9003\n102 9002\n103 9001\n");
  assert.deepEqual(kept.hidden.leftOut, []);
  assert.equal(kept.refusal, undefined);
});

test("a post of the never-show list is refused at every circle", async (t) => {
  const target = fixture(t);
  const labels = [label("101"), label("102")];
  target.database.exec((await target.plan(labels)).importParts.join(""));

  for (const allowOlder of [false, true]) {
    const refused = await target.plan(labels, {
      neverShow: "# head\n102  # content\n103\n",
      allowOlder,
    });
    assert.deepEqual(refused.hidden.neverShow, ["102"]);
    assert.match(refused.refusal ?? "", /1 posts.*never-show list: 102\./);
    await assert.rejects(
      writeShinagakiAnalysisImport(refused, join(target.directory, "x")),
      /never-show/,
    );
  }
  // An import without the post is the way to remove its label.
  const without = await target.plan([label("101")], {
    leftOut: "7 7\n",
    neverShow: "102\n103\n",
    allowRemoved: 1,
  });
  assert.equal(without.refusal, undefined);
  assert.deepEqual(without.hidden.live, ["102"]);
  assert.match(
    describeShinagakiAnalysisImport(without),
    /1 on the left-out list, 2 on the never-show list; the target serves 1 never-show labels/,
  );
});

test("a list of hidden posts is read completely or not at all", async (t) => {
  assert.deepEqual(
    parseLeftOut("# head\r\n\r\n1 5\r\n1 6 # x\n3 7\n"),
    new Map([
      ["1", new Set([5, 6])],
      ["3", new Set([7])],
    ]),
  );
  for (const line of ["1", "1 x", "x 1", "1 0", "1 5 6", "1,5", "1 *"])
    assert.throws(() => parseLeftOut(`9 9\n${line}\n`), /Line 2.*left-out/);
  assert.deepEqual(
    parseNeverShow("# head\n1\n2 # x\n1\n"),
    new Set(["1", "2"]),
  );
  for (const empty of ["", "\n", "# only a head\n"]) {
    assert.throws(() => parseLeftOut(empty), /left-out list is empty/);
    assert.throws(() => parseNeverShow(empty), /never-show list is empty/);
  }
  // Also when the two files are swapped.
  for (const line of ["1 5", "x", "1,2", "-1"])
    assert.throws(() => parseNeverShow(`9\n${line}\n`), /Line 2.*never-show/);

  const target = fixture(t);
  for (const path of ["leftOutPath", "neverShowPath"] as const) {
    const options = target.package([label("101")]);
    rmSync(options[path]);
    await assert.rejects(
      planShinagakiAnalysisImport({
        ...options,
        liveStatePath: target.liveState(),
      }),
      /ENOENT/,
    );
  }
});

test("a post without a circle is rejected", async (t) => {
  await assert.rejects(
    fixture(t).plan([label("101", { wcIDs: [] })]),
    /Shinagaki post of a circle/,
  );
});

interface PackageOverrides {
  eventNumber?: number;
  snapshotRevision?: string;
  snapshotGeneration?: number;
  manifest?: Record<string, unknown>;
  update?: FixtureUpdate;
  otherUpdates?: FixtureUpdate[];
  leftOut?: string;
  neverShow?: string;
}

interface ImportFlags {
  allowOlder?: boolean;
  allowEarlierCrawl?: boolean;
  allowUnknownAge?: boolean;
  allowRemoved?: number;
}

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "cominavi-shinagaki-analysis-"));
  const database = new DatabaseSync(":memory:");
  t.after(() => {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });
  database.exec("PRAGMA foreign_keys = ON");
  database.exec(shinagakiImportSchema);
  addCatalog(database, 109, catalogVersion, catalogSHA256, [9001, 9002]);
  addCrawl(database, 109, crawl, 1, catalogSHA256);
  let count = 0;
  const packageOf = (
    labels: FixtureLabel[],
    overrides: PackageOverrides = {},
  ) =>
    writePackage(join(directory, `package-${(count += 1)}`), {
      eventNumber: 109,
      snapshotRevision: crawl,
      snapshotGeneration: 1,
      labels,
      ...overrides,
    });
  const liveState = () =>
    writeLiveState(database, 109, join(directory, "live.json"));
  return {
    directory,
    database,
    package: packageOf,
    liveState,
    plan: (
      labels: FixtureLabel[],
      {
        allowOlder,
        allowEarlierCrawl,
        allowUnknownAge,
        allowRemoved,
        ...overrides
      }: PackageOverrides & ImportFlags = {},
    ): Promise<ShinagakiAnalysisImportPlan> =>
      planShinagakiAnalysisImport({
        ...packageOf(labels, overrides),
        liveStatePath: liveState(),
        importedAt: 1_798_000_000 + count,
        ...(allowOlder === undefined ? {} : { allowOlder }),
        ...(allowEarlierCrawl === undefined ? {} : { allowEarlierCrawl }),
        ...(allowUnknownAge === undefined ? {} : { allowUnknownAge }),
        ...(allowRemoved === undefined ? {} : { allowRemoved }),
      }),
    head: () =>
      rows(database, "SELECT revision FROM shinagaki_analysis_heads")[0]
        ?.revision,
  };
}

function label(
  postID: string,
  options: {
    wcIDs?: number[];
    handle?: string;
    model?: string;
    status?: "complete" | "partial";
    confidence?: number;
    products?: (number | null)[];
    items?: unknown[];
    offers?: (number | null)[];
    conflicts?: number;
    labeledAt?: string;
  } = {},
): FixtureLabel {
  const priced = (name: string, prices: (number | null)[]) =>
    prices.map((price, index) => ({
      id: `${name}_${index + 1}`,
      name_original: `${name}${index + 1}`,
      price_jpy: price,
    }));
  return {
    postID,
    handle: options.handle ?? "Alpha",
    wcIDs: options.wcIDs ?? [9001],
    model: options.model ?? "claude-fixture",
    result: {
      status: options.status ?? "complete",
      overall_confidence: options.confidence ?? 0.98,
      event: { name: "コミックマーケット109" },
      circle: { participation_type: "direct" },
      products: options.items ?? priced("本", options.products ?? [500]),
      offers: priced("セット", options.offers ?? []),
      conflicts: Array.from({ length: options.conflicts ?? 0 }, () => ({
        field: "price",
      })),
      ...(options.labeledAt === undefined
        ? {}
        : { labeling: { labeled_at: options.labeledAt } }),
    },
  };
}

function partsOf(files: { partPaths: string[] }): string {
  return files.partPaths.map((path) => readFileSync(path, "utf8")).join("");
}

function rows(database: DatabaseSync, query: string) {
  return database
    .prepare(query)
    .all()
    .map((row) => ({ ...row }));
}

function outputs(directory: string): string[] {
  return readdirSync(directory).filter(
    (name) => !name.startsWith("package-") && name !== "live.json",
  );
}
