-- Cross-machine writes, P1 (docs/features/cross-machine-collaboration.md,
-- services/crossMachine/). Each machine keeps both sides: what it asked of
-- another machine, and what another machine asked of it.

-- On the target: one row per write another machine asked for, keyed by that
-- machine's id and the request id it made before sending, so a retried
-- request finds its row and is answered from it. The thread, tree and turn
-- ids are fixed when the row is written: a restart that finds the thread made
-- and its first turn missing starts that turn, never another thread.
-- start_thread waits in awaiting_approval for this machine's user.
CREATE TABLE IF NOT EXISTS peer_inbound_requests (
  source_machine_id    TEXT NOT NULL,
  request_id           TEXT NOT NULL,
  source_machine_name  TEXT NOT NULL,
  -- The caller's connection to this machine: ids handed back are written as remote:<it>:<id>.
  caller_connection_id TEXT NOT NULL,
  op                   TEXT NOT NULL CHECK (op IN ('send_message', 'start_thread')),
  -- What makes two requests with one id the same write (op, target and text).
  args_hash            TEXT NOT NULL,
  workspace_id         TEXT NOT NULL,
  node_id              TEXT NOT NULL,
  tree_id              TEXT,
  turn_id              TEXT NOT NULL,
  title                TEXT,
  text                 TEXT NOT NULL,
  from_node_id         TEXT NOT NULL,
  from_title           TEXT NOT NULL,
  hop                  INTEGER NOT NULL,
  reply_returns        INTEGER NOT NULL CHECK (reply_returns IN (0, 1)),
  -- start_thread: the runtime and permission choice the card named.
  runtime_id           TEXT,
  permission_choice    TEXT,
  state                TEXT NOT NULL CHECK (state IN ('awaiting_approval', 'approved', 'started', 'declined', 'failed')),
  detail               TEXT,
  -- 1 once its reply (or its decline) is in peer_reply_events.
  reply_queued         INTEGER NOT NULL DEFAULT 0 CHECK (reply_queued IN (0, 1)),
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL,
  decided_at           INTEGER,
  PRIMARY KEY (source_machine_id, request_id)
);

-- The approvals this machine's user has to answer, and the writes whose reply is still owed.
CREATE INDEX IF NOT EXISTS idx_peer_inbound_open ON peer_inbound_requests (state, updated_at)
  WHERE state IN ('awaiting_approval', 'approved') OR (state = 'started' AND reply_returns = 1 AND reply_queued = 0);

-- On the target: the caller's reply queue. The caller pulls the events after
-- its cursor; a pull with a later cursor confirms the events before it, which
-- are then dropped. One event per write.
CREATE TABLE IF NOT EXISTS peer_reply_events (
  seq               INTEGER PRIMARY KEY AUTOINCREMENT,
  source_machine_id TEXT NOT NULL,
  request_id        TEXT NOT NULL,
  body              TEXT NOT NULL,
  created_at        INTEGER NOT NULL,
  UNIQUE (source_machine_id, request_id)
);

-- On the caller: one row per write this machine sent, written before it was
-- sent. state: unknown while no answer came back (the request may or may not
-- have reached the target); the target's state once one did.
CREATE TABLE IF NOT EXISTS peer_outbound_requests (
  request_id      TEXT PRIMARY KEY,
  connection_id   TEXT NOT NULL,
  machine_id      TEXT NOT NULL,
  op              TEXT NOT NULL CHECK (op IN ('send_message', 'start_thread')),
  -- The request body as sent; a retry sends it again unchanged.
  request         TEXT NOT NULL,
  owner_user_id   TEXT,
  workspace_id    TEXT NOT NULL,
  caller_node_id  TEXT NOT NULL,
  caller_turn_id  TEXT,
  -- The reply turn's hop (THREAD_WAKE_MAX_HOPS).
  reply_hop       INTEGER NOT NULL,
  wake            INTEGER NOT NULL CHECK (wake IN (0, 1)),
  state           TEXT NOT NULL CHECK (state IN ('unknown', 'awaiting_approval', 'started', 'declined', 'failed', 'replied')),
  -- The thread it reached (PeerThreadRefV1, in this machine's reference form).
  thread          TEXT,
  detail          TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

-- The poll: connections with a write whose answer or reply is still to come.
CREATE INDEX IF NOT EXISTS idx_peer_outbound_open ON peer_outbound_requests (connection_id)
  WHERE state IN ('unknown', 'awaiting_approval', 'started');

-- On the caller: each reply event recorded, once, with the wake that tells the
-- thread (written in the same transaction), and the cursor it pulls after.
CREATE TABLE IF NOT EXISTS peer_inbound_replies (
  machine_id  TEXT NOT NULL,
  request_id  TEXT NOT NULL,
  seq         INTEGER NOT NULL,
  wake_id     TEXT,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (machine_id, request_id)
);

CREATE TABLE IF NOT EXISTS peer_reply_cursors (
  machine_id  TEXT PRIMARY KEY,
  after_seq   INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
