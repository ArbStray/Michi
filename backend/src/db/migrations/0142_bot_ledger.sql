-- A Bot's ledger (D3): one line per event in its sessions, append-only,
-- deduped by event_key (the durable source's identity, never text or time).
-- Source references have no FK so deleting a message, run or row keeps the
-- line; purging the Bot's workspace or the Bot takes them.
CREATE TABLE IF NOT EXISTS bot_ledger_lines (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,
  bot_id         TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  owner_user_id  TEXT NOT NULL,
  workspace_id   TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  event_key      TEXT NOT NULL,
  kind           TEXT NOT NULL,
  text           TEXT NOT NULL,
  node_id        TEXT,
  database_id    TEXT,
  row_id         TEXT,
  message_id     TEXT,
  request_id     TEXT,
  created_at     INTEGER NOT NULL,
  UNIQUE (bot_id, event_key)
);

CREATE INDEX IF NOT EXISTS idx_bot_ledger_delta ON bot_ledger_lines (owner_user_id, bot_id, seq);

-- How far a reading Bot has read a ledger (its own or another Bot's): lines at
-- or below last_seq reached one of its turns. Advanced only past lines a
-- delivered turn carried.
CREATE TABLE IF NOT EXISTS bot_ledger_cursors (
  reader_bot_id  TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  source_bot_id  TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  owner_user_id  TEXT NOT NULL,
  last_seq       INTEGER NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  updated_at     INTEGER NOT NULL,
  PRIMARY KEY (reader_bot_id, source_bot_id)
);
