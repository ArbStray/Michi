ALTER TABLE scheduled_jobs ADD COLUMN run_mode TEXT NOT NULL DEFAULT 'interactive'
  CHECK (run_mode IN ('interactive', 'unattended'));
