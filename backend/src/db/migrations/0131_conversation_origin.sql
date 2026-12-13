-- Who started a root conversation when it was not the person (the sidebar's
-- Recent sections). NULL is the person's own conversation.
--   origin 'scheduled': a scheduled job's run made it; origin_job_id names the job.
--   origin 'michi': Michi started it on its own (a Today item's prework).
-- claimed_at: when the person first wrote in it after its first message, or
-- moved a Scheduled-only run to its workspace; NULL until then.
-- Server-owned like scheduled_only_job_id: graph snapshots cannot set or clear
-- them, and a branch does not take them from its parent (only roots have one).
-- Intentionally no FK on origin_job_id: a deleted job's runs stay its runs.
ALTER TABLE nodes ADD COLUMN origin TEXT CHECK (origin IN ('scheduled', 'michi'));
ALTER TABLE nodes ADD COLUMN origin_job_id TEXT;
ALTER TABLE nodes ADD COLUMN claimed_at INTEGER;

-- Backfill. Maintenance runs keep maintenance_job_id and no origin. An
-- extracted branch (forked_from_node_id) is a root holding a copy of its
-- parent's first message: it is the person's.

-- A scheduled job's run points at the root it made.
UPDATE nodes SET origin = 'scheduled', origin_job_id = (
    SELECT r.job_id FROM scheduled_job_runs r JOIN scheduled_jobs j ON j.id = r.job_id
     WHERE r.node_id = nodes.id AND j.execution_kind = 'scheduled'
     ORDER BY r.started_at LIMIT 1)
 WHERE parent_node_id IS NULL AND origin IS NULL AND maintenance_job_id IS NULL
   AND EXISTS (SELECT 1 FROM scheduled_job_runs r JOIN scheduled_jobs j ON j.id = r.job_id
     WHERE r.node_id = nodes.id AND j.execution_kind = 'scheduled');

-- A run whose run row is gone: its first user message is the job's input.
UPDATE nodes SET origin = 'scheduled', origin_job_id = (
    SELECT json_extract(CASE WHEN json_valid(m.metadata) THEN m.metadata END, '$.scheduledJobId')
      FROM messages m WHERE m.node_id = nodes.id AND m.role = 'user' ORDER BY m.seq LIMIT 1)
 WHERE parent_node_id IS NULL AND origin IS NULL AND maintenance_job_id IS NULL AND forked_from_node_id IS NULL
   AND (SELECT json_extract(CASE WHEN json_valid(m.metadata) THEN m.metadata END, '$.scheduledJobId')
      FROM messages m WHERE m.node_id = nodes.id AND m.role = 'user' ORDER BY m.seq LIMIT 1) IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM scheduled_jobs j WHERE j.execution_kind = 'maintenance' AND j.id = (
    SELECT json_extract(CASE WHEN json_valid(m.metadata) THEN m.metadata END, '$.scheduledJobId')
      FROM messages m WHERE m.node_id = nodes.id AND m.role = 'user' ORDER BY m.seq LIMIT 1));

-- Michi's own step on a Today item: recorded as prework, or named on its first message.
UPDATE nodes SET origin = 'michi'
 WHERE parent_node_id IS NULL AND origin IS NULL AND maintenance_job_id IS NULL
   AND id IN (SELECT node_id FROM companion_item_work WHERE origin = 'prework');
UPDATE nodes SET origin = 'michi'
 WHERE parent_node_id IS NULL AND origin IS NULL AND maintenance_job_id IS NULL AND forked_from_node_id IS NULL
   AND (SELECT json_extract(CASE WHEN json_valid(m.metadata) THEN m.metadata END, '$.startedFrom.kind') = 'today'
          AND json_extract(CASE WHEN json_valid(m.metadata) THEN m.metadata END, '$.startedFrom.auto') = 1
      FROM messages m WHERE m.node_id = nodes.id AND m.role = 'user' ORDER BY m.seq LIMIT 1);

-- Claimed by the first user message after the first that the person wrote:
-- its metadata sets none of shared CHAT_SENT_BY_MICHI_KEYS (pages/chatBlocks.ts).
UPDATE nodes SET claimed_at = (
    SELECT m.created_at FROM messages m
     WHERE m.node_id = nodes.id AND m.role = 'user'
       AND m.seq > (SELECT MIN(f.seq) FROM messages f WHERE f.node_id = nodes.id AND f.role = 'user')
       AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(m.metadata) THEN m.metadata END) k
         WHERE k.key IN ('autoContinue', 'companionSend', 'threadMessage', 'scheduledJobId', 'agentRunWake')
           AND k.type <> 'null')
     ORDER BY m.seq LIMIT 1)
 WHERE origin IS NOT NULL AND claimed_at IS NULL;
