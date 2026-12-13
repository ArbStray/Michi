CREATE TABLE native_fork_anchors (
    node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    runtime_id TEXT NOT NULL,
    native_session_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    message_role TEXT NOT NULL CHECK (message_role IN ('user', 'assistant')),
    native_message_id TEXT NOT NULL,
    PRIMARY KEY (node_id, runtime_id, native_session_id, message_id)
);

INSERT INTO native_fork_anchors (node_id, runtime_id, native_session_id, message_id, message_role, native_message_id)
SELECT node_id, 'claude', native_session_id, message_id, message_role, native_message_id FROM claude_fork_anchors;
DROP TABLE claude_fork_anchors;
