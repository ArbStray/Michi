-- A Bot's task (D2, D14) is a row of its workspace's Pages task database; this
-- table holds what the row's cells do not: its Bot, its one task session, where
-- its work stands, and where a handoff's result goes back to. The row's Status
-- and Bot cells are projections services/bots/botTasks.ts writes.
-- Keyed by (database_id, row_id) with no row FK: saveDatabase replaces rows on
-- every edit, so a row FK would cascade away on any save. A task whose row is
-- gone (deleted, until undo) is hidden; a database purge takes its tasks.
CREATE TABLE IF NOT EXISTS bot_tasks (
  database_id       TEXT NOT NULL REFERENCES page_databases(id) ON DELETE CASCADE,
  row_id            TEXT NOT NULL,
  owner_user_id     TEXT NOT NULL,
  workspace_id      TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  bot_id            TEXT NOT NULL REFERENCES bots(id) ON DELETE RESTRICT,
  session_node_id   TEXT UNIQUE REFERENCES nodes(id) ON DELETE SET NULL,
  title             TEXT NOT NULL,
  goal              TEXT NOT NULL DEFAULT '',
  state             TEXT NOT NULL DEFAULT 'running'
                    CHECK (state IN ('idle', 'running', 'asking_bot', 'waiting_user', 'done', 'failed', 'stopped')),
  origin            TEXT NOT NULL CHECK (origin IN ('bot', 'user', 'handoff', 'routine')),
  requester_bot_id  TEXT REFERENCES bots(id) ON DELETE SET NULL,
  reply_to          TEXT CHECK (reply_to IS NULL OR json_valid(reply_to)),
  request           TEXT CHECK (request IS NULL OR json_valid(request)),
  result            TEXT,
  error             TEXT,
  operation_id      TEXT,
  started_at        INTEGER NOT NULL,
  ended_at          INTEGER,
  updated_at        INTEGER NOT NULL,
  PRIMARY KEY (database_id, row_id)
);

CREATE INDEX IF NOT EXISTS idx_bot_tasks_bot ON bot_tasks (owner_user_id, bot_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_bot_tasks_requester
  ON bot_tasks (requester_bot_id, updated_at) WHERE requester_bot_id IS NOT NULL;
-- open_task retried with the same operation id opens nothing new.
CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_tasks_operation
  ON bot_tasks (owner_user_id, operation_id) WHERE operation_id IS NOT NULL;

-- Steps (D18): milestones a task writes. source_key dedupes a retried write.
-- status: running, waiting (on request_id's card) or done; a failed or
-- stopped task leaves its last step as it was.
CREATE TABLE IF NOT EXISTS task_steps (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  id           TEXT NOT NULL UNIQUE,
  database_id  TEXT NOT NULL REFERENCES page_databases(id) ON DELETE CASCADE,
  row_id       TEXT NOT NULL,
  source_key   TEXT NOT NULL,
  text         TEXT NOT NULL,
  result       TEXT,
  status       TEXT NOT NULL CHECK (status IN ('running', 'waiting', 'done')),
  request_id   TEXT,
  closed_by    TEXT CHECK (closed_by IS NULL OR closed_by IN ('bot', 'user', 'system')),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  UNIQUE (database_id, row_id, source_key)
);

CREATE INDEX IF NOT EXISTS idx_task_steps_task ON task_steps (database_id, row_id, seq);
