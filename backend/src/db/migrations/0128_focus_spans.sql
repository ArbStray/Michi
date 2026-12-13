-- Time the user spent on each item (a thread, a Page, a mock, a file) while
-- Michi was in front of them: the window focused and visible, the item in the
-- focused pane, and some input in the last few minutes. One row per stretch
-- of attention from one window (services/timeSpent.ts merges the window's
-- 30-second beats into it). item_key groups what counts as one item
-- (thread:<root node>, page:<page>, mock:<name>, file:<path>, ...); title and
-- workspace_id are as the window last named them. closed: the window said the
-- user left this item, so the next beat starts a new row. Times are the
-- backend's clock. Scoped to its owner; a workspace's rows go with it.
CREATE TABLE IF NOT EXISTS focus_spans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_user_id TEXT NOT NULL,
  window_id TEXT NOT NULL CHECK (length(window_id) <= 128),
  item_key TEXT NOT NULL CHECK (length(item_key) <= 400),
  kind TEXT NOT NULL CHECK (kind IN ('thread', 'page', 'mock', 'file', 'web', 'review', 'terminal', 'workflow', 'today')),
  title TEXT NOT NULL CHECK (length(title) <= 200),
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL CHECK (ended_at >= started_at),
  closed INTEGER NOT NULL DEFAULT 0 CHECK (closed IN (0, 1))
);
CREATE INDEX IF NOT EXISTS idx_focus_spans_window ON focus_spans(owner_user_id, window_id, ended_at DESC);
CREATE INDEX IF NOT EXISTS idx_focus_spans_time ON focus_spans(owner_user_id, ended_at);
CREATE INDEX IF NOT EXISTS idx_focus_spans_workspace ON focus_spans(workspace_id) WHERE workspace_id IS NOT NULL;
