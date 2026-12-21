import { getDb, isDbOpen } from '../db';
import { ownerMatchParams, ownerMatchSql } from '../agentOwner';

// The node, turn and workspace reads the Bot code in the agent and route
// layers needs, which reach the database through services, not the raw
// handle (backend/scripts/dependencyRules.cjs). Each answers "none" while no
// database is open.

/** Whether the node is a Bot's conversation: its main chat or a task session. */
export function isBotNode(nodeId: string): boolean {
  if (!isDbOpen()) return false;
  return !!(getDb().prepare('SELECT bot_id FROM nodes WHERE id=?').get(nodeId) as { bot_id: string | null } | undefined)?.bot_id;
}

/** A Bot conversation's workspace owner (null: a workspace without one); undefined for an ordinary node. */
export function botNodeOwner(nodeId: string): { ownerUserId: string | null } | undefined {
  if (!isDbOpen()) return undefined;
  const node = getDb().prepare('SELECT n.bot_id,w.owner_user_id FROM nodes n JOIN workspaces w ON w.id=n.workspace_id WHERE n.id=?')
    .get(nodeId) as { bot_id: string | null; owner_user_id: string | null } | undefined;
  return node?.bot_id ? { ownerUserId: node.owner_user_id } : undefined;
}

/** The node's newest turn: latest start, then latest written. */
export function latestTurnId(nodeId: string): string | undefined {
  if (!isDbOpen()) return undefined;
  return (getDb().prepare('SELECT turn_id FROM turns WHERE node_id=? ORDER BY started_at DESC,rowid DESC LIMIT 1')
    .get(nodeId) as { turn_id: string } | undefined)?.turn_id;
}

export function turnExists(turnId: string): boolean {
  return isDbOpen() && getDb().prepare('SELECT 1 FROM turns WHERE turn_id=?').get(turnId) !== undefined;
}

/** The owner's live workspace used most recently, where the built-in Bot is placed. */
export function latestLiveWorkspaceId(owner: string): string | undefined {
  if (!isDbOpen()) return undefined;
  return (getDb().prepare(`SELECT w.id FROM workspaces w WHERE ${ownerMatchSql()}
      AND w.deleted_at IS NULL AND w.archived_at IS NULL AND w.purged_at IS NULL
      ORDER BY COALESCE((SELECT MAX(t.last_active_at) FROM trees t WHERE t.workspace_id=w.id AND t.archived_at IS NULL),
        w.updated_at) DESC, w.id LIMIT 1`).get(...ownerMatchParams(owner)) as { id: string } | undefined)?.id;
}
