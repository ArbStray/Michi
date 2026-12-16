-- A chat follows a CR (services/crFollow/): the agent raised or updated it
-- there (`cr` printed "Created code review" and its link), or the user
-- pasted it there and asked to follow it. One chat follows many CRs; one row
-- per chat and CR. Nothing here reads REMOTE: the Companion's CR poll
-- (companion/sources/cr.ts) does, and after each poll a follow of a CR it
-- observed compares what it saw. A follow ends when its CR merges or closes,
-- and when its chat is archived or put in the Trash; deleting the chat
-- deletes it.
CREATE TABLE IF NOT EXISTS cr_follows (
  id             TEXT PRIMARY KEY,
  owner_user_id  TEXT NOT NULL,
  workspace_id   TEXT NOT NULL,
  node_id        TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  cr             TEXT NOT NULL,
  origin         TEXT NOT NULL CHECK (origin IN ('agent', 'user')),
  -- The turn that started (or last renewed) the follow.
  turn_id        TEXT,
  state          TEXT NOT NULL DEFAULT 'watching' CHECK (state IN ('watching', 'ended')),
  ended_reason   TEXT,
  -- 1 once what the CR already had when the follow began is recorded as seen.
  seeded         INTEGER NOT NULL DEFAULT 0 CHECK (seeded IN (0, 1)),
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  UNIQUE (node_id, cr)
);

-- After each CR poll: the follows still watching the CRs it observed.
CREATE INDEX IF NOT EXISTS idx_cr_follows_watching ON cr_follows (cr) WHERE state = 'watching';

-- Each change a follow has seen, once (the dedup across polls and restarts):
-- comment:<ref>, analyzer:<id>:r<revision>, conflict:r<revision>,
-- approved:r<revision>, mergeable:r<revision>. wake_id is the wake that told
-- the chat, written in the same transaction as that wake; NULL for what was
-- already there when the follow began.
CREATE TABLE IF NOT EXISTS cr_follow_events (
  follow_id   TEXT NOT NULL REFERENCES cr_follows(id) ON DELETE CASCADE,
  event_key   TEXT NOT NULL,
  wake_id     TEXT,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (follow_id, event_key)
);

-- A wake renders its changes at delivery.
CREATE INDEX IF NOT EXISTS idx_cr_follow_events_wake ON cr_follow_events (wake_id) WHERE wake_id IS NOT NULL;
