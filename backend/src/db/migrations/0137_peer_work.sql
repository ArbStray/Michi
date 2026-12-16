-- Cross-machine P2: preserve P1 records and widen the write operations.


CREATE TABLE peer_inbound_requests_p2 (
  source_machine_id    TEXT NOT NULL,
  request_id           TEXT NOT NULL,
  source_machine_name  TEXT NOT NULL,
  -- The caller's connection to this machine: ids handed back are written as remote:<it>:<id>.
  caller_connection_id TEXT NOT NULL,
  op                   TEXT NOT NULL CHECK (op IN ('send_message', 'start_thread', 'start_run', 'create_scheduled_job')),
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
  payload TEXT,
  entity_id TEXT,
  PRIMARY KEY (source_machine_id, request_id)
);

INSERT INTO peer_inbound_requests_p2 (source_machine_id, request_id, source_machine_name, caller_connection_id, op, args_hash, workspace_id, node_id, tree_id, turn_id, title, text, from_node_id, from_title, hop, reply_returns, runtime_id, permission_choice, state, detail, reply_queued, created_at, updated_at, decided_at) SELECT source_machine_id, request_id, source_machine_name, caller_connection_id, op, args_hash, workspace_id, node_id, tree_id, turn_id, title, text, from_node_id, from_title, hop, reply_returns, runtime_id, permission_choice, state, detail, reply_queued, created_at, updated_at, decided_at FROM peer_inbound_requests;

DROP TABLE peer_inbound_requests;

ALTER TABLE peer_inbound_requests_p2 RENAME TO peer_inbound_requests;

CREATE INDEX IF NOT EXISTS idx_peer_inbound_open ON peer_inbound_requests (state, updated_at)
  WHERE state IN ('awaiting_approval', 'approved') OR (state = 'started' AND reply_returns = 1 AND reply_queued = 0);

CREATE TABLE peer_outbound_requests_p2 (
  request_id      TEXT PRIMARY KEY,
  connection_id   TEXT NOT NULL,
  machine_id      TEXT NOT NULL,
  op              TEXT NOT NULL CHECK (op IN ('send_message', 'start_thread', 'start_run', 'create_scheduled_job')),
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
  updated_at      INTEGER NOT NULL,
  run TEXT,
  job TEXT
);

INSERT INTO peer_outbound_requests_p2 (request_id, connection_id, machine_id, op, request, owner_user_id, workspace_id, caller_node_id, caller_turn_id, reply_hop, wake, state, thread, detail, created_at, updated_at) SELECT request_id, connection_id, machine_id, op, request, owner_user_id, workspace_id, caller_node_id, caller_turn_id, reply_hop, wake, state, thread, detail, created_at, updated_at FROM peer_outbound_requests;

DROP TABLE peer_outbound_requests;

ALTER TABLE peer_outbound_requests_p2 RENAME TO peer_outbound_requests;

CREATE INDEX IF NOT EXISTS idx_peer_outbound_open ON peer_outbound_requests (connection_id)
  WHERE state IN ('unknown', 'awaiting_approval', 'started');
