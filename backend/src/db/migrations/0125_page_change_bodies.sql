ALTER TABLE page_changes RENAME TO previous_page_changes;
CREATE TABLE page_changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  owner_user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  page_id TEXT REFERENCES pages(id) ON DELETE CASCADE,
  database_id TEXT REFERENCES page_databases(id) ON DELETE CASCADE,
  target_key TEXT NOT NULL,
  target TEXT NOT NULL CHECK(json_valid(target)),
  batch_id TEXT NOT NULL,
  op TEXT NOT NULL,
  before_json TEXT CHECK(before_json IS NULL OR json_valid(before_json)),
  after_json TEXT CHECK(after_json IS NULL OR json_valid(after_json)),
  forward_json TEXT CHECK(forward_json IS NULL OR json_valid(forward_json)),
  inverse_json TEXT CHECK(inverse_json IS NULL OR json_valid(inverse_json)),
  base_rev INTEGER NOT NULL CHECK(base_rev >= 1),
  applied_rev INTEGER,
  previous_head_id TEXT,
  source TEXT NOT NULL CHECK(json_valid(source)),
  source_node_id TEXT,
  proposal_state TEXT CHECK(proposal_state IN ('pending','accepted','dismissed')),
  application_state TEXT CHECK(application_state IN ('applied','reverted')),
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  row_action TEXT,
  row_conversations INTEGER NOT NULL DEFAULT 0,
  database_title_changed INTEGER NOT NULL DEFAULT 0,
  CHECK((page_id IS NOT NULL) != (database_id IS NOT NULL)),
  CHECK((proposal_state IS NULL AND application_state IS NOT NULL)
    OR (proposal_state IN ('pending','dismissed') AND application_state IS NULL)
    OR (proposal_state = 'accepted' AND application_state IS NOT NULL))
);
INSERT INTO page_changes
  SELECT *, CASE WHEN json_extract(after_json,'$.kind')='row' THEN
      CASE WHEN json_extract(after_json,'$.exists')=0 THEN 'removed' WHEN json_extract(before_json,'$.exists')=1 THEN 'updated' ELSE 'added' END END,
    COALESCE(json_array_length(after_json,'$.row.values.threads'), 0),
    CASE WHEN json_extract(before_json,'$.kind')='database'
    AND json_extract(before_json,'$.database.title') IS NOT json_extract(after_json,'$.database.title') THEN 1 ELSE 0 END
  FROM previous_page_changes;
UPDATE sqlite_sequence SET seq = MAX(seq, (SELECT seq FROM sqlite_sequence WHERE name='previous_page_changes'))
  WHERE name='page_changes' AND EXISTS (SELECT 1 FROM sqlite_sequence WHERE name='previous_page_changes');
DROP TABLE previous_page_changes;

CREATE INDEX idx_page_changes_page ON page_changes(page_id, seq);
CREATE INDEX idx_page_changes_database ON page_changes(database_id, seq);
CREATE INDEX idx_page_changes_batch ON page_changes(workspace_id, batch_id, seq);
CREATE INDEX idx_page_changes_source ON page_changes(workspace_id, source_node_id, seq);
CREATE INDEX idx_page_changes_target ON page_changes(workspace_id, target_key, seq);
CREATE INDEX IF NOT EXISTS idx_page_changes_database_pending ON page_changes(database_id, seq) WHERE proposal_state='pending';
CREATE INDEX IF NOT EXISTS idx_page_changes_database_created ON page_changes(database_id, created_at) WHERE database_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_page_changes_source_node ON page_changes(source_node_id);
CREATE INDEX IF NOT EXISTS idx_page_changes_database_source ON page_changes(database_id, source_node_id);
CREATE INDEX IF NOT EXISTS idx_page_changes_page_created ON page_changes(page_id, created_at);
CREATE INDEX IF NOT EXISTS idx_page_changes_page_pending ON page_changes(page_id, seq) WHERE proposal_state='pending';
