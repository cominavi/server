-- Keep 0009's first 20,000 updates and its CHECK. Older writers omit this
-- column. Only a larger publication contributes to the second part.
ALTER TABLE crawler_snapshot_versions ADD COLUMN extra_update_count INTEGER NOT NULL DEFAULT 0
  CHECK (extra_update_count = 0 OR (update_count = 20000 AND extra_update_count BETWEEN 1 AND 20000));
