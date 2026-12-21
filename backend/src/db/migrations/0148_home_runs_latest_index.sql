-- The newest finished home summary (firstRunStore.finishedSummaryRun) is
-- ordered by updated_at, which no index held: the lookup read every finished
-- summary's row, and updated_at sits after result_json, about 90 KB a summary,
-- so each row read its overflow pages (51 MB for 570 runs; 4.5 s once on the
-- owner's data.db, 2026-12-21). With fingerprint in it the index answers alone.
CREATE INDEX IF NOT EXISTS idx_meta_agent_home_runs_owner_updated
  ON meta_agent_home_runs(owner_user_id, kind, state, updated_at, fingerprint);
