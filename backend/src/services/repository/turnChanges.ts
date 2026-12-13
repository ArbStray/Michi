import type { ReviewFile } from 'michi-shared';
import { getDb, prepareCached, runInTransaction } from '../db';

/**
 * A turn's record of what it changed (migration 0130). `kept`: the files and their diff; `too_large`:
 * the diff was over the cap, only the files were stored; `cleared`: the retention sweep dropped the diff.
 */
export type TurnChangesState = 'kept' | 'too_large' | 'cleared';
/** `turn_diff`: the runtime's own net diff of the turn (Codex); `file_change`: Michi diffed each file's before and after. */
export type TurnChangesSource = 'turn_diff' | 'file_change';

export interface TurnChangesRecord {
  messageId: string;
  nodeId: string;
  files: ReviewFile[];
  /** The turn's unified diff; null unless `kept`. */
  patch: string | null;
  state: TurnChangesState;
  source: TurnChangesSource;
  createdAt: number;
}

interface Row {
  message_id: string;
  node_id: string;
  files: string;
  patch: string | null;
  state: TurnChangesState;
  source: TurnChangesSource;
  created_at: number;
}

function recordOf(row: Row): TurnChangesRecord {
  let files: ReviewFile[] = [];
  try {
    const parsed: unknown = JSON.parse(row.files);
    if (Array.isArray(parsed)) files = parsed as ReviewFile[];
  } catch {
    // A row whose list cannot be read lists nothing.
  }
  return {
    messageId: row.message_id,
    nodeId: row.node_id,
    files,
    patch: row.state === 'kept' ? row.patch : null,
    state: row.state,
    source: row.source,
    createdAt: row.created_at,
  };
}

/** One record per assistant message; a second one for the same message replaces the first. */
export function saveTurnChanges(record: TurnChangesRecord): void {
  prepareCached(`INSERT INTO turn_changes (message_id, node_id, files, patch, state, source, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(message_id) DO UPDATE SET node_id = excluded.node_id, files = excluded.files, patch = excluded.patch,
      state = excluded.state, source = excluded.source, created_at = excluded.created_at`)
    .run(record.messageId, record.nodeId, JSON.stringify(record.files), record.state === 'kept' ? record.patch : null,
      record.state, record.source, record.createdAt);
}

/** The record of this node's assistant message, owner-scoped on a cloud backend like listMessages. */
export function getTurnChanges(nodeId: string, messageId: string, userId?: string): TurnChangesRecord | null {
  const row = process.env.MICHI_CLOUD === '1' && userId !== undefined
    ? getDb().prepare(`SELECT t.* FROM turn_changes t JOIN nodes n ON t.node_id = n.id JOIN workspaces w ON n.workspace_id = w.id
        WHERE t.message_id = ? AND t.node_id = ? AND w.owner_user_id = ?`).get(messageId, nodeId, userId)
    : prepareCached('SELECT * FROM turn_changes WHERE message_id = ? AND node_id = ?').get(messageId, nodeId);
  return row ? recordOf(row as unknown as Row) : null;
}

/**
 * The retention sweep's step (services/dataRetention.ts): records older than `keptDays` drop their diff
 * and keep their file list, `limit` at a time.
 */
export function pruneTurnChanges(now: number, keptDays: number, limit: number): { changed: number; more: boolean } {
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Invalid turn changes retention batch');
  return runInTransaction(() => {
    const cutoff = now - keptDays * 24 * 60 * 60 * 1000;
    const ids = prepareCached(`SELECT message_id FROM turn_changes WHERE state = 'kept' AND created_at <= ?
      ORDER BY created_at LIMIT ?`).all(cutoff, limit + 1) as Array<{ message_id: string }>;
    const more = ids.length > limit;
    if (more) ids.pop();
    const clear = prepareCached("UPDATE turn_changes SET patch = NULL, state = 'cleared' WHERE message_id = ? AND state = 'kept'");
    let changed = 0;
    for (const { message_id } of ids) changed += Number(clear.run(message_id).changes);
    return { changed, more };
  });
}
