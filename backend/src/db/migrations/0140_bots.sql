-- Bots (D1): a long-lived role with one main chat. Its settings live here and
-- change only in Bot settings, never from a chat. main_node_id is NULL only
-- between minting the Bot and creating its main chat in the same transaction,
-- or after a purge took the chat; services/bots recreate it then.
-- read_exclusions: Bot ids whose ledgers this Bot does not read (D17: every
-- other Bot of the owner is readable unless listed). Bots are archived, not
-- deleted; nothing cascades from a Bot into conversations, tasks or jobs.
CREATE TABLE IF NOT EXISTS bots (
  id                    TEXT PRIMARY KEY NOT NULL,
  owner_user_id         TEXT NOT NULL,
  name                  TEXT NOT NULL,
  name_key              TEXT NOT NULL,
  role_text             TEXT NOT NULL DEFAULT '',
  shape                 TEXT NOT NULL
                        CHECK (shape IN ('michi', 'hex', 'diamond', 'triangle', 'circle', 'square')),
  color                 TEXT CHECK (color IS NULL OR color IN ('c1', 'c2', 'c3', 'c4', 'c5')),
  builtin               INTEGER NOT NULL DEFAULT 0 CHECK (builtin IN (0, 1)),
  main_node_id          TEXT UNIQUE REFERENCES nodes(id) ON DELETE SET NULL,
  default_workspace_id  TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
  runtime_profile       TEXT NOT NULL CHECK (json_valid(runtime_profile)),
  permission_tier       TEXT NOT NULL DEFAULT 'ask'
                        CHECK (permission_tier IN ('ask', 'approve_for_me', 'trust', 'yolo')),
  memory_mode           TEXT NOT NULL DEFAULT 'own' CHECK (memory_mode IN ('own', 'shared')),
  memory                TEXT NOT NULL DEFAULT '',
  read_exclusions       TEXT NOT NULL DEFAULT '[]'
                        CHECK (json_valid(read_exclusions) AND json_type(read_exclusions) = 'array'),
  position              INTEGER NOT NULL DEFAULT 0,
  revision              INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at            INTEGER NOT NULL,
  updated_at            INTEGER NOT NULL,
  archived_at           INTEGER
);

-- Names are unique per owner among live Bots, case-insensitively (name_key),
-- so ask_bot and handoff can name one. One built-in Michi Bot per owner.
CREATE UNIQUE INDEX IF NOT EXISTS idx_bots_owner_name
  ON bots (owner_user_id, name_key) WHERE archived_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_bots_owner_builtin
  ON bots (owner_user_id) WHERE builtin = 1;
CREATE INDEX IF NOT EXISTS idx_bots_owner_position
  ON bots (owner_user_id, position);

-- The Bot a conversation belongs to: its main chat, a task session, or a
-- branch under either (D7: a branch stays with its Bot). Server-owned like
-- origin: graph snapshots cannot set or clear it; a branch takes its parent's.
ALTER TABLE nodes ADD COLUMN bot_id TEXT REFERENCES bots(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_nodes_bot ON nodes (bot_id) WHERE bot_id IS NOT NULL;

-- A routine a Bot set up runs as that Bot.
ALTER TABLE scheduled_jobs ADD COLUMN bot_id TEXT REFERENCES bots(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_bot ON scheduled_jobs (bot_id) WHERE bot_id IS NOT NULL;
