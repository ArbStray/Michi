-- A review names one interaction in one worker turn, never just a numeric request.
CREATE TABLE bot_approval_reviews (
  owner_user_id TEXT NOT NULL,
  interaction_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  database_id TEXT NOT NULL,
  row_id TEXT NOT NULL,
  node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  turn_id TEXT NOT NULL,
  request_id INTEGER NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('permission', 'user_input')),
  action TEXT NOT NULL CHECK (json_valid(action)),
  options TEXT NOT NULL CHECK (json_valid(options)),
  verdict TEXT NOT NULL CHECK (json_valid(verdict)),
  egress INTEGER NOT NULL CHECK (egress IN (0, 1)),
  tier TEXT NOT NULL CHECK (tier IN ('ask', 'approve_for_me', 'trust', 'yolo')),
  state TEXT NOT NULL CHECK (state IN ('pending', 'recommended', 'answered', 'stale')),
  judgment TEXT CHECK (judgment IS NULL OR judgment IN ('block', 'recommend_allow', 'recommend_deny', 'approve')),
  reason TEXT,
  wake_id TEXT,
  review_turn_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner_user_id, interaction_id),
  FOREIGN KEY (database_id, row_id) REFERENCES bot_tasks(database_id, row_id) ON DELETE CASCADE
);
CREATE INDEX idx_bot_approval_pending ON bot_approval_reviews (owner_user_id, bot_id, state);
