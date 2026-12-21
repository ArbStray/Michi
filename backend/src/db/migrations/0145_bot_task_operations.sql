-- Identities survive process restarts and Pages' replace-all row saves.
ALTER TABLE bot_tasks ADD COLUMN transition_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bot_tasks ADD COLUMN episode_step_seq INTEGER NOT NULL DEFAULT 0;

CREATE TABLE bot_step_writes (
  database_id TEXT NOT NULL REFERENCES page_databases(id) ON DELETE CASCADE,
  row_id TEXT NOT NULL,
  source_key TEXT NOT NULL,
  step_id TEXT NOT NULL REFERENCES task_steps(id) ON DELETE CASCADE,
  PRIMARY KEY (database_id, row_id, source_key)
);
