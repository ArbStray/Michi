-- What a turn changed, as its runtime reported it (services/review/turnChanges.ts): the files with
-- their counts, and the turn's unified diff until the retention sweep clears it after 30 days
-- (state 'cleared') or when it is over 1 MiB (state 'too_large', never kept). Keyed by the turn's
-- assistant message, so every path that deletes a chat's messages deletes this with them.
CREATE TABLE turn_changes (
    message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    node_id TEXT NOT NULL,
    files TEXT NOT NULL,
    patch TEXT,
    state TEXT NOT NULL CHECK (state IN ('kept', 'too_large', 'cleared')),
    source TEXT NOT NULL CHECK (source IN ('turn_diff', 'file_change')),
    created_at INTEGER NOT NULL
);

CREATE INDEX idx_turn_changes_kept ON turn_changes(created_at) WHERE state = 'kept';
