-- A complete crawler snapshot is about 1.6 kB for each event. The 16 MiB
-- bound of crawler_snapshot_versions.byte_count rejects a publication from
-- about 10,600 events, and Comiket 109 (33,014 circles) is expected to pass
-- that. The Worker keeps its own, lower bound on what it accepts; this CHECK
-- only has to stay above it.
--
-- SQLite cannot alter a CHECK constraint, so the table is rebuilt with every
-- other column and constraint unchanged. It is the parent of foreign keys in
-- crawler_snapshot_heads, crawler_snapshot_publication_receipts and
-- shinagaki_analysis_versions, and D1 always enforces foreign keys. A rename
-- would rewrite those references, so the table is dropped and created again
-- under its own name. None of the references has an ON DELETE action: the
-- drop only counts the child rows as deferred violations, and the insert of
-- the same parent rows clears each of them before the transaction commits.

PRAGMA defer_foreign_keys = ON;

CREATE TABLE migration_0017_crawler_snapshot_versions AS
SELECT * FROM crawler_snapshot_versions;

DROP TABLE crawler_snapshot_versions;

CREATE TABLE crawler_snapshot_versions (
  event_number INTEGER NOT NULL,
  revision TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  generation INTEGER NOT NULL,
  catalog_payload_sha256 TEXT NOT NULL,
  matching_policy_revision TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  update_count INTEGER NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  object_sha256 TEXT NOT NULL,
  byte_count INTEGER NOT NULL,
  publication_cursor INTEGER NOT NULL,
  published_at INTEGER NOT NULL,
  PRIMARY KEY (event_number, revision),
  UNIQUE (event_number, generation),
  CHECK (event_number > 0 AND event_number <= 10000),
  CHECK (schema_version = 1),
  CHECK (generation > 0),
  CHECK (length(revision) = 64 AND revision NOT GLOB '*[^0-9a-f]*'),
  CHECK (length(catalog_payload_sha256) = 64 AND catalog_payload_sha256 NOT GLOB '*[^0-9a-f]*'),
  CHECK (length(matching_policy_revision) BETWEEN 1 AND 128),
  CHECK (update_count >= 0 AND update_count <= 20000),
  CHECK (length(object_sha256) = 64 AND object_sha256 NOT GLOB '*[^0-9a-f]*'),
  CHECK (byte_count > 0 AND byte_count <= 67108864),
  CHECK (publication_cursor >= 0)
) STRICT, WITHOUT ROWID;

INSERT INTO crawler_snapshot_versions (
  event_number, revision, schema_version, generation,
  catalog_payload_sha256, matching_policy_revision, observed_at,
  update_count, object_key, object_sha256, byte_count, publication_cursor,
  published_at
)
SELECT
  event_number, revision, schema_version, generation,
  catalog_payload_sha256, matching_policy_revision, observed_at,
  update_count, object_key, object_sha256, byte_count, publication_cursor,
  published_at
FROM migration_0017_crawler_snapshot_versions;

DROP TABLE migration_0017_crawler_snapshot_versions;

PRAGMA defer_foreign_keys = OFF;
PRAGMA foreign_key_check;
