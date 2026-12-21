import type { BotPermissionTier, BotRuntimeProfile, BotTaskDto, BotTaskRef, BotTaskState } from 'michi-shared';
import { getDb } from '../../db';
import { workspaceOwnerMatches } from '../../agentOwner';
import { BotError } from '../contract';
import { botEvents } from '../events';

export interface BotRecord {
  id: string; name: string; default_workspace_id: string | null; runtime_profile: string;
  permission_tier: BotPermissionTier; read_exclusions: string;
}
export function liveBot(owner: string, id: string): BotRecord {
  const row = getDb().prepare('SELECT * FROM bots WHERE id=? AND owner_user_id=? AND archived_at IS NULL')
    .get(id, owner) as BotRecord | undefined;
  if (!row) throw new BotError('not_found', 'Bot not found');
  return row;
}
export function liveWorkspace(owner: string, id: string): void {
  const row = getDb().prepare('SELECT owner_user_id,deleted_at,archived_at,purged_at FROM workspaces WHERE id=?')
    .get(id) as { owner_user_id: string | null; deleted_at: number | null; archived_at: number | null; purged_at: number | null } | undefined;
  if (!row || !workspaceOwnerMatches(row.owner_user_id, owner) || row.deleted_at !== null ||
    row.archived_at !== null || row.purged_at !== null) throw new BotError('not_found', 'Live workspace not found');
}
export interface TaskRecord {
  database_id: string; row_id: string; workspace_id: string; bot_id: string; session_node_id: string | null;
  title: string; goal: string; state: BotTaskState; origin: BotTaskDto['origin'];
  requester_bot_id: string | null; reply_to: string | null; parent_message: string | null; request: string | null;
  result: string | null; error: string | null; started_at: number; ended_at: number | null; updated_at: number;
  transition_seq: number; episode_step_seq: number;
}
export function taskRecord(owner: string, ref: BotTaskRef): TaskRecord | null {
  const row = getDb().prepare(`SELECT t.* FROM bot_tasks t
    JOIN page_databases d ON d.id=t.database_id AND d.owner_user_id=t.owner_user_id AND d.workspace_id=t.workspace_id
    JOIN page_database_rows r ON r.database_id=t.database_id AND r.id=t.row_id
    JOIN bots b ON b.id=t.bot_id AND b.owner_user_id=t.owner_user_id AND b.archived_at IS NULL
    WHERE t.owner_user_id=? AND t.workspace_id=? AND t.database_id=? AND t.row_id=? AND d.deleted_at IS NULL`)
    .get(owner, ref.workspaceId, ref.databaseId, ref.rowId) as TaskRecord | undefined;
  if (!row) return null;
  try { liveWorkspace(owner, ref.workspaceId); } catch (error) {
    if (error instanceof BotError) return null;
    throw error;
  }
  return row;
}
export function requireTask(owner: string, ref: BotTaskRef): TaskRecord {
  const row = taskRecord(owner, ref);
  if (!row) throw new BotError('not_found', 'Task not found');
  return row;
}
export function touchTask(owner: string, ref: BotTaskRef): void {
  const task = requireTask(owner, ref);
  getDb().prepare('UPDATE bot_tasks SET updated_at=MAX(updated_at+1,?) WHERE database_id=? AND row_id=?')
    .run(Date.now(), ref.databaseId, ref.rowId);
  publishTask(owner, task);
}
export function publishTask(owner: string, task: TaskRecord): void {
  botEvents.publish(owner, { change: 'task', botId: task.bot_id, workspaceId: task.workspace_id, rowId: task.row_id });
}
export const taskRef = (row: TaskRecord): BotTaskRef =>
  ({ workspaceId: row.workspace_id, databaseId: row.database_id, rowId: row.row_id });
export const runtimeProfile = (bot: BotRecord): BotRuntimeProfile => JSON.parse(bot.runtime_profile) as BotRuntimeProfile;
