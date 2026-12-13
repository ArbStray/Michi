ALTER TABLE agent_runs ADD COLUMN events_cleared_at INTEGER;

CREATE INDEX idx_agent_runs_event_retention ON agent_runs(completed_at, id)
  WHERE events_cleared_at IS NULL AND completed_at IS NOT NULL;
