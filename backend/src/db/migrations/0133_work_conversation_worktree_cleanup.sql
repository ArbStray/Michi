-- A work conversation's worktree that cleanup removed (services/workConversationWorktreeCleanup.ts)
-- keeps its row: removed_at says when, base_commit then names the commit the branch was at, and
-- the conversation's next session makes the worktree again (ensureWorkConversationCwd).
-- kept_reason is why the latest check kept a worktree cleanup would otherwise remove
-- (uncommitted_changes, unpushed_commits, in_use, ...), checked_at when that check ran.
ALTER TABLE work_conversation_worktrees ADD COLUMN removed_at INTEGER;
ALTER TABLE work_conversation_worktrees ADD COLUMN kept_reason TEXT;
ALTER TABLE work_conversation_worktrees ADD COLUMN checked_at INTEGER;
