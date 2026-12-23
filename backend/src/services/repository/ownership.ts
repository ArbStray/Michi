import { getDb, prepareCached } from '../db';
import type { NodeRow } from './nodes';

// --- Ownership helpers (used by ownership middleware) ---

/** Returns the workspace_id for a node/chat id, or null if not found.
 *  Single SQL hit — no caching. Used by requireChatOwner / requireNodeOwner. */
export function getNodeWorkspaceId(nodeId: string): string | null {
  const row = getDb()
    .prepare('SELECT workspace_id FROM nodes WHERE id = ?')
    .get(nodeId) as { workspace_id: string } | undefined;
  return row?.workspace_id ?? null;
}

/** A chat's node and the last turn SQLite applied to it (nulls when none was). */
export interface NodeReplayCursor extends Pick<NodeRow, 'last_applied_turn_id' | 'last_applied_seq'> {
  nodeId: string;
}

/**
 * The nodes these identifiers are bound to, as getNodeSessionBinding resolves
 * each, with their replay watermarks: one query for the node ids, which is
 * nearly all of them, then one by one the runtime session ids among them.
 */
export function readNodeReplayCursors(identifiers: readonly string[], userId?: string | null): Map<string, NodeReplayCursor> {
  const found = new Map<string, NodeReplayCursor>();
  const cloud = process.env.MICHI_CLOUD === '1';
  if (identifiers.length === 0 || (cloud && !userId)) return found;
  const read = (nodeIds: readonly string[]): Map<string, NodeReplayCursor> => {
    const rows = prepareCached(
      `SELECT n.id AS nodeId, n.last_applied_turn_id, n.last_applied_seq FROM nodes n
       ${cloud ? 'JOIN workspaces w ON w.id = n.workspace_id' : ''}
       WHERE n.id IN (SELECT value FROM json_each(?)) AND n.purged_at IS NULL ${cloud ? 'AND w.owner_user_id = ?' : ''}`,
    ).all(JSON.stringify(nodeIds), ...(cloud ? [userId!] : [])) as unknown as NodeReplayCursor[];
    return new Map(rows.map((row) => [row.nodeId, row]));
  };
  const byNodeId = read(identifiers.map((identifier) => identifier.trim()));
  for (const identifier of identifiers) {
    const row = byNodeId.get(identifier.trim());
    if (row) { found.set(identifier, row); continue; }
    const binding = getNodeSessionBinding(identifier, userId);
    const bound = binding && read([binding.nodeId]).get(binding.nodeId);
    if (bound) found.set(identifier, bound);
  }
  return found;
}

export interface NodeSessionBinding {
  nodeId: string;
  workspaceId: string;
}

/**
 * Resolve a Michi node/workspace binding from either a node id or a runtime
 * session id. Prefer the node id path, then fall back to persisted ACP /
 * external session ids for older callers that only have the runtime id.
 */
export function getNodeSessionBinding(identifier: string, userId?: string | null): NodeSessionBinding | null {
  const trimmed = identifier.trim();
  if (!trimmed) return null;
  if (process.env.MICHI_CLOUD === '1' && !userId) return null;

  const lookup = (column: 'id' | 'acp_session_id' | 'external_session_id'): NodeSessionBinding | null => {
    let sql = `SELECT n.id, n.workspace_id FROM nodes n`;
    const params: string[] = [trimmed];
    if (process.env.MICHI_CLOUD === '1' && userId) {
      sql += ' JOIN workspaces w ON w.id = n.workspace_id';
    }
    sql += ` WHERE n.${column} = ? AND n.purged_at IS NULL`;
    if (process.env.MICHI_CLOUD === '1' && userId) {
      sql += ' AND w.owner_user_id = ?';
      params.push(userId);
    }
    const row = getDb().prepare(sql).get(...params) as { id: string; workspace_id: string } | undefined;
    return row ? { nodeId: row.id, workspaceId: row.workspace_id } : null;
  };

  return lookup('id') ?? lookup('acp_session_id') ?? lookup('external_session_id');
}
