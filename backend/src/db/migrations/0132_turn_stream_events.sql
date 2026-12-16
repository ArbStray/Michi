-- A turn's stream events as ChatHub stamped them, so GET /chats/:id/stream replays a turn the process no
-- longer holds (services/turnStreamEvents.ts). Written with the turn's checkpoints and finalization;
-- consecutive text chunks of one write are one row: seq is the last chunk's, first_seq the first's,
-- chunk_lengths each chunk's text length. event_id is `${turn_id}:${seq}`. Keyed by the turn and by its
-- assistant message, so every path that deletes a turn or a chat's messages deletes these with them; the
-- retention sweep drops a finished turn's rows a day after it ended.
CREATE TABLE turn_stream_events (
    turn_id TEXT NOT NULL REFERENCES turns(turn_id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    event_id TEXT NOT NULL,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    first_seq INTEGER NOT NULL,
    chunk_lengths TEXT,
    payload TEXT NOT NULL,
    PRIMARY KEY (turn_id, seq),
    CHECK (first_seq <= seq),
    CHECK (event_id = turn_id || ':' || seq)
);

CREATE INDEX idx_turn_stream_events_message ON turn_stream_events(message_id);
