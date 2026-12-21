-- A person's message in a branch claims its conversation's root, as one in
-- the root does (0131, turnPersistence.recipes claimByPersonMessage): a
-- branch the person opened with its first message, one an agent spawned with
-- a later one. Before this only the root's own messages claimed, so a
-- scheduled run the person branched from stayed under its job's row and left
-- Recent with the job's next run. Backfill those claims from live branches,
-- at the first such message. Person-written: its metadata sets none of shared
-- CHAT_SENT_BY_MICHI_KEYS (pages/chatBlocks.ts).
UPDATE nodes SET claimed_at = (
    SELECT MIN(m.created_at) FROM nodes b
      JOIN messages m ON m.node_id = b.id AND m.role = 'user'
     WHERE b.tree_id = nodes.tree_id AND b.workspace_id = nodes.workspace_id
       AND b.parent_node_id IS NOT NULL AND b.deleted_at IS NULL AND b.purged_at IS NULL
       AND (b.spawned_by_agent = 0
         OR m.seq > (SELECT MIN(f.seq) FROM messages f WHERE f.node_id = b.id AND f.role = 'user'))
       AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(m.metadata) THEN m.metadata END) k
         WHERE k.key IN ('autoContinue', 'companionSend', 'threadMessage', 'scheduledJobId', 'agentRunWake', 'crWake')
           AND k.type <> 'null'))
 WHERE origin IS NOT NULL AND claimed_at IS NULL AND parent_node_id IS NULL
   AND id IN (SELECT root_node_id FROM trees WHERE trees.id = nodes.tree_id);
