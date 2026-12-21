-- Reasons survive delivery so replay cannot owe the same report again.
CREATE TABLE bot_wake_reasons (
  owner_user_id TEXT NOT NULL,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  event_key TEXT NOT NULL,
  wake_id TEXT NOT NULL,
  input TEXT NOT NULL,
  PRIMARY KEY (bot_id, event_key)
);
CREATE INDEX idx_bot_wake_reasons_wake ON bot_wake_reasons(wake_id);

-- Seal a batch when its queue position starts. Until then, new reasons join
-- it; afterwards they owe the next turn.
CREATE TABLE bot_wake_batches (
  wake_id TEXT PRIMARY KEY,
  sealed INTEGER NOT NULL DEFAULT 0
);

-- A task carries scope for its lifetime (turn_id = ''); a directed question
-- carries it for the one requested turn. Exclusions only accumulate.
CREATE TABLE bot_read_scopes (
  node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  turn_id TEXT NOT NULL,
  exclusions TEXT NOT NULL,
  PRIMARY KEY (node_id, turn_id)
);

-- All message writers, including the DB worker and steering/checkpoint
-- writers, meet here. Only a person's message in the actual task session
-- belongs in this ledger; synthetic prompts and user branches do not.
CREATE TRIGGER bot_task_user_message AFTER INSERT ON messages
WHEN NEW.role = 'user' AND length(trim(NEW.content)) > 0
  AND (NEW.metadata IS NULL OR json_valid(NEW.metadata))
  AND NOT EXISTS (
    SELECT 1 FROM json_each(CASE WHEN json_valid(NEW.metadata) THEN NEW.metadata ELSE '{}' END)
    WHERE key IN ('threadMessage','scheduledJobId','companionSend','autoContinue',
                  'agentRunWake','crWake','botWake','redoes','startedFrom')
      AND type <> 'null'
  )
BEGIN
  INSERT INTO bot_ledger_lines
    (bot_id,owner_user_id,workspace_id,event_key,kind,text,node_id,database_id,row_id,message_id,created_at)
  SELECT t.bot_id,t.owner_user_id,t.workspace_id,'message:' || NEW.id,'user_said',
    substr(NEW.content,1,150),NEW.node_id,t.database_id,t.row_id,NEW.id,NEW.created_at
  FROM bot_tasks t JOIN bots b ON b.id=t.bot_id AND b.owner_user_id=t.owner_user_id
    JOIN workspaces w ON w.id=t.workspace_id
  WHERE t.session_node_id=NEW.node_id AND b.archived_at IS NULL
    AND w.deleted_at IS NULL AND w.archived_at IS NULL AND w.purged_at IS NULL
  ON CONFLICT(bot_id,event_key) DO NOTHING;
END;
