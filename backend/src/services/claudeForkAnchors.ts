import type { ClaudeForkBoundary } from 'michi-runtime';
import { getDb } from './db';

export function saveClaudeForkBoundary(input: ClaudeForkBoundary): void {
  getDb().prepare(`INSERT OR REPLACE INTO claude_fork_boundaries (node_id, native_session_id, boundary_at)
    SELECT n.id, ?, ? FROM nodes n
    WHERE n.id = ? AND n.kind = 'chat' AND n.runtime_id = 'claude' AND n.deleted_at IS NULL AND n.purged_at IS NULL`)
    .run(input.nativeSessionId, input.boundaryAt, input.nodeId);
}

export function readClaudeForkBoundary(nodeId: string, nativeSessionId: string): string | null {
  const row = getDb().prepare(`SELECT b.boundary_at FROM claude_fork_boundaries b JOIN nodes n ON n.id = b.node_id
    WHERE b.node_id = ? AND b.native_session_id = ?
      AND n.kind = 'chat' AND n.runtime_id = 'claude' AND n.deleted_at IS NULL AND n.purged_at IS NULL`).get(nodeId, nativeSessionId) as { boundary_at: string } | undefined;
  return row?.boundary_at ?? null;
}
