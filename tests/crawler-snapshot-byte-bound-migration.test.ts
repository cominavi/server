import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

const migrationName = "0017_crawler_snapshot_byte_bound.sql";
const tables = [
  "crawler_snapshot_versions",
  "crawler_snapshot_heads",
  "crawler_snapshot_publication_receipts",
  "shinagaki_analysis_versions",
] as const;

function databaseBeforeMigration(): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  database.exec("PRAGMA foreign_keys = ON");
  for (const name of readdirSync("migrations")
    .filter((file) => file.endsWith(".sql") && file < migrationName)
    .sort()) {
    database.exec(readFileSync(`migrations/${name}`, "utf8"));
  }
  return database;
}

/** D1 applies one migration file in one transaction. */
function migrate(database: DatabaseSync): void {
  database.exec("BEGIN IMMEDIATE");
  database.exec(readFileSync(`migrations/${migrationName}`, "utf8"));
  database.exec("COMMIT");
}

function versionRow(generation: number, byteCount: number): string {
  const revision = String(generation).repeat(64).slice(0, 64);
  return `(
    108, '${revision}', 1, ${generation}, '${"c".repeat(64)}', 'policy-v5',
    ${generation}, 8142, 'crawler-realtime/v1/events/108/sha256/${revision}.json',
    '${"d".repeat(64)}', ${byteCount}, ${generation + 3400}, ${generation + 10}
  )`;
}

function seed(database: DatabaseSync): void {
  const revision = "2".repeat(64);
  database.exec(`
    INSERT INTO crawler_snapshot_versions VALUES
      ${versionRow(1, 1)}, ${versionRow(2, 16_777_216)};
    INSERT INTO crawler_snapshot_heads (
      event_number, revision, generation, publication_cursor,
      publication_idempotency_key, updated_at
    ) VALUES (108, '${revision}', 2, 3402, 'snapshot:c108:g2:fixture', 12);
    INSERT INTO crawler_snapshot_publication_receipts (
      idempotency_key, payload_sha256, event_number, base_revision, revision,
      generation, result_json, created_at
    ) VALUES
      ('snapshot:c108:g1:fixture', '${"e".repeat(64)}', 108, 'none',
       '${"1".repeat(64)}', 1, '{}', 11),
      ('snapshot:c108:g2:fixture', '${"f".repeat(64)}', 108,
       '${"1".repeat(64)}', '${revision}', 2, '{}', 12);
    INSERT INTO shinagaki_analysis_versions (
      event_number, revision, schema_version, source_archive_sha256,
      source_index_sha256, source_snapshot_revision,
      source_snapshot_generation, models_json, model_count, record_count,
      complete_count, partial_count, insufficient_count, product_count,
      offer_count, conflict_record_count, conflict_count, result_json_bytes,
      imported_at
    ) VALUES (
      108, '${"a".repeat(64)}', 1, '${"b".repeat(64)}', '${"c".repeat(64)}',
      '${revision}', 2, '["model"]', 1, 1, 1, 0, 0, 0, 0, 0, 0, 2, 13
    );
  `);
}

function rows(database: DatabaseSync): Record<string, unknown[]> {
  return Object.fromEntries(
    tables.map((table) => [
      table,
      database
        .prepare(`SELECT * FROM ${table} ORDER BY 1, 2`)
        .all()
        .map((row) => ({ ...row })),
    ]),
  );
}

function schema(database: DatabaseSync): Map<string, string | null> {
  return new Map(
    (
      database
        .prepare(
          "SELECT type || ':' || name AS id, sql FROM sqlite_schema ORDER BY 1",
        )
        .all() as Array<{ id: string; sql: string | null }>
    ).map((row) => [row.id, row.sql]),
  );
}

test("the byte bound migration keeps every snapshot row and every reference to it", () => {
  const database = databaseBeforeMigration();
  seed(database);
  const rowsBefore = rows(database);
  const schemaBefore = schema(database);
  assert.equal(rowsBefore.crawler_snapshot_versions!.length, 2);

  migrate(database);

  assert.deepEqual(rows(database), rowsBefore);
  assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  assert.deepEqual(
    database.prepare("PRAGMA integrity_check").all().map((row) => ({ ...row })),
    [{ integrity_check: "ok" }],
  );

  // Only the bound changed: no object appeared or disappeared, and the
  // child tables still name crawler_snapshot_versions as their parent.
  const schemaAfter = schema(database);
  assert.deepEqual([...schemaAfter.keys()], [...schemaBefore.keys()]);
  for (const [id, sql] of schemaBefore) {
    assert.equal(
      schemaAfter.get(id),
      id === "table:crawler_snapshot_versions"
        ? sql!.replace("byte_count <= 16777216", "byte_count <= 67108864")
        : sql,
      id,
    );
  }
  assert.match(
    schemaAfter.get("table:crawler_snapshot_versions")!,
    /byte_count <= 67108864/,
  );
});

test("after the byte bound migration the foreign keys and the other checks still hold", () => {
  const database = databaseBeforeMigration();
  seed(database);
  assert.throws(
    () =>
      database.exec(
        `INSERT INTO crawler_snapshot_versions VALUES ${versionRow(3, 16_777_217)}`,
      ),
    /CHECK constraint failed/,
  );

  migrate(database);

  assert.deepEqual(
    database.prepare("PRAGMA foreign_keys").all().map((row) => ({ ...row })),
    [{ foreign_keys: 1 }],
  );
  database.exec(
    `INSERT INTO crawler_snapshot_versions VALUES ${versionRow(3, 67_108_864)}`,
  );
  for (const invalid of [
    versionRow(4, 67_108_865),
    versionRow(4, 0),
    // A second row for generation 3, and a second object for one key.
    versionRow(3, 5).replace("'3333", "'4444"),
  ]) {
    assert.throws(
      () =>
        database.exec(
          `INSERT INTO crawler_snapshot_versions VALUES ${invalid}`,
        ),
      /constraint failed/,
      invalid,
    );
  }
  // The head, a receipt and an analysis version refer to generation 2.
  assert.throws(
    () =>
      database.exec(
        `DELETE FROM crawler_snapshot_versions WHERE generation = 2`,
      ),
    /FOREIGN KEY constraint failed/,
  );
  assert.throws(
    () =>
      database.exec(
        `UPDATE crawler_snapshot_heads SET revision = '${"9".repeat(64)}'`,
      ),
    /FOREIGN KEY constraint failed/,
  );
  database.exec(`
    UPDATE crawler_snapshot_heads
    SET revision = '${"3".repeat(64)}', generation = 3
  `);
});

test("the byte bound migration applies to a database without snapshots", () => {
  const database = databaseBeforeMigration();
  migrate(database);
  assert.deepEqual(rows(database).crawler_snapshot_versions, []);
  assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
});
