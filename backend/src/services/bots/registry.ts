import { randomUUID } from 'node:crypto';
import { type BotCreateInput, type BotDto, type BotListItem, type BotPreview, type BotRuntimeProfile, BOT_DEFAULT_MEMORY_MODE, BOT_DEFAULT_PERMISSION_TIER, nodePermissionForTier } from 'michi-shared';
import { getDb, runInTransaction } from '../db';
import { getNode, type WorkspaceRow } from '../dbRepository';
import { ownerMatchParams, ownerMatchSql } from '../agentOwner';
import { getNodeSessionBinding } from '../repository/ownership';
import { ensureDurableGraphNode } from '../graphCommands';
import { getAgentConfig, resolveRuntimeProfile } from '../agentConfig';
import { getRuntime } from '../../agents/registry';
import { resolveNewThreadProfile } from '../threadProfile';
import { BOT_OPEN_WORK_STATES, queueBotProfileChange, writeBotPermission } from './registry/settings';
import { validateBotInput, validateBotRuntime, botNameKey } from './registry/validation';
import { BotError, type BotCaller, type BotNodeResolver, type BotRegistry } from './contract';
import { botEvents } from './events';
import { refreshBotOption } from './tasks';

interface BotRow {
  id: string; owner_user_id: string; name: string; role_text: string;
  shape: BotDto['shape']; color: BotDto['color']; builtin: number;
  main_node_id: string | null; default_workspace_id: string | null; runtime_profile: string;
  permission_tier: BotDto['permissionTier']; memory_mode: BotDto['memoryMode']; memory: string;
  read_exclusions: string; position: number; revision: number; created_at: number; updated_at: number;
  archived_at: number | null;
}

function dto(row: BotRow): BotDto {
  return {
    id: row.id, name: row.name, role: row.role_text, shape: row.shape, color: row.color, builtin: row.builtin === 1,
    mainNodeId: row.main_node_id ?? '', defaultWorkspaceId: row.default_workspace_id ?? '',
    runtime: JSON.parse(row.runtime_profile), permissionTier: row.permission_tier, memoryMode: row.memory_mode,
    memory: row.memory, readExclusions: JSON.parse(row.read_exclusions), position: row.position,
    revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at, archivedAt: row.archived_at,
  };
}

function rowFor(owner: string, id: string): BotRow | undefined {
  return getDb().prepare('SELECT * FROM bots WHERE id=? AND owner_user_id=? AND archived_at IS NULL')
    .get(id, owner) as BotRow | undefined;
}

function requiredRow(owner: string, id: string): BotRow {
  const row = rowFor(owner, id);
  if (!row) throw new BotError('not_found', 'Bot not found');
  return row;
}

function workspaceFor(owner: string, id: string): WorkspaceRow {
  const row = getDb().prepare(`SELECT w.* FROM workspaces w WHERE w.id=? AND ${ownerMatchSql()}
    AND w.deleted_at IS NULL AND w.archived_at IS NULL AND w.purged_at IS NULL`)
    .get(id, ...ownerMatchParams(owner)) as WorkspaceRow | undefined;
  if (!row) throw new BotError('not_found', 'Workspace not found');
  return row;
}

function validateReferences(owner: string, workspaceId: string, exclusions: string[], self?: string): void {
  workspaceFor(owner, workspaceId);
  for (const id of exclusions) {
    if (id === self || !rowFor(owner, id)) throw new BotError('invalid', 'Read exclusions must name other live Bots of this owner');
  }
}

function uniqueName(owner: string, name: string, self = ''): void {
  if (getDb().prepare('SELECT 1 FROM bots WHERE owner_user_id=? AND name_key=? AND archived_at IS NULL AND id<>?')
    .get(owner, botNameKey(name), self)) throw new BotError('conflict', 'A Bot with this name already exists');
}

/** Synchronous inside the Bot transaction: no visible Bot can have a half-created main chat. */
function createMain(row: BotRow, workspace: WorkspaceRow): string {
  const nodeId = `n-${randomUUID()}`;
  const treeId = `t-${randomUUID()}`;
  const now = Date.now();
  ensureDurableGraphNode({
    ownerUserId: workspace.owner_user_id ?? null,
    workspace: { id: workspace.id, name: workspace.name, cwd: workspace.cwd, createdAt: workspace.created_at,
      activeTreeId: workspace.active_tree_id ?? null },
    tree: { id: treeId, rootNodeId: nodeId, name: row.name, lastActiveAt: now, createdAt: now },
    node: { id: nodeId, treeId, parentNodeId: null, kind: 'chat', title: row.name, createdAt: now },
    edges: [],
  }, { botId: row.id });
  const profile: BotRuntimeProfile = JSON.parse(row.runtime_profile);
  const permission = nodePermissionForTier(row.permission_tier);
  getDb().prepare(`UPDATE nodes SET bot_id=?, runtime_id=?, provider_id=?, model_id=?, reasoning=?,
    permission_mode=?, permission_approve_for_me=? WHERE id=?`).run(
    row.id, profile.runtimeId, profile.providerId ?? null, profile.modelId, profile.reasoning ?? null,
    permission.mode, permission.approveForMe ? 1 : 0, nodeId,
  );
  getDb().prepare('UPDATE bots SET main_node_id=? WHERE id=?').run(nodeId, row.id);
  return nodeId;
}

function botNodesFollowingNow(owner: string, botId: string): string[] {
  const open = BOT_OPEN_WORK_STATES.map(() => '?').join(',');
  return (getDb().prepare(`SELECT n.id FROM nodes n JOIN workspaces w ON w.id = n.workspace_id
    WHERE n.bot_id = ? AND ${ownerMatchSql()} AND n.deleted_at IS NULL AND n.purged_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM bot_tasks t WHERE t.session_node_id = n.id AND t.state IN (${open}))`)
    .all(botId, ...ownerMatchParams(owner), ...BOT_OPEN_WORK_STATES) as Array<{ id: string }>).map(row => row.id);
}

function insert(owner: string, input: BotCreateInput, builtin = false): BotDto {
  validateReferences(owner, input.defaultWorkspaceId, input.readExclusions);
  uniqueName(owner, input.name);
  const now = Date.now();
  const id = `bot-${randomUUID()}`;
  getDb().prepare(`INSERT INTO bots (id, owner_user_id, name, name_key, role_text, shape, color, builtin,
    default_workspace_id, runtime_profile, permission_tier, memory_mode, memory, read_exclusions, position, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position),-1)+1 FROM bots WHERE owner_user_id=?), ?, ?)`)
    .run(id, owner, input.name, botNameKey(input.name), input.role, builtin ? 'michi' : input.shape,
      builtin ? null : input.color, builtin ? 1 : 0, input.defaultWorkspaceId, JSON.stringify(input.runtime),
      input.permissionTier, input.memoryMode, input.memory ?? '', JSON.stringify(input.readExclusions), owner, now, now);
  createMain(requiredRow(owner, id), workspaceFor(owner, input.defaultWorkspaceId));
  botEvents.publish(owner, { change: 'bot', botId: id, workspaceId: input.defaultWorkspaceId });
  return dto(requiredRow(owner, id));
}

/** The list row's line for a task that waits on the user: its request, or why it failed, with its title. */
function attentionPreview(task: {
  state: 'waiting_user' | 'failed'; request: string | null; error: string | null; ended_at: number | null; updated_at: number; title: string;
}): BotPreview {
  const request = task.state === 'waiting_user' && task.request ? JSON.parse(task.request) as { short?: string; since?: number } : null;
  const parts = task.state === 'failed' ? [task.title, task.error] : [request?.short, task.title];
  return {
    kind: task.state === 'failed' ? 'failed' : 'pending',
    text: parts.map(part => part?.trim()).filter(Boolean).join(' · '),
    at: task.state === 'failed' ? task.ended_at ?? task.updated_at : request?.since ?? task.updated_at,
    by: 'bot',
  };
}

async function newProfile(profile: BotRuntimeProfile): Promise<BotRuntimeProfile> {
  const parsed = validateBotRuntime(profile);
  const runtime = getRuntime(parsed.runtimeId);
  if (!runtime) throw new BotError('unavailable', 'Bot runtime is not available');
  const resolved = await resolveNewThreadProfile(runtime, parsed);
  return { runtimeId: parsed.runtimeId, ...resolved, modelId: resolved.modelId ?? parsed.modelId };
}

export const botRegistry: BotRegistry = {
  get(owner, id) { const row = rowFor(owner, id); return row ? dto(row) : null; },
  findByName(owner, name) {
    const row = getDb().prepare('SELECT * FROM bots WHERE owner_user_id=? AND name_key=? AND archived_at IS NULL')
      .get(owner, botNameKey(name)) as BotRow | undefined;
    return row ? dto(row) : null;
  },
  list(owner) {
    const rows = getDb().prepare('SELECT * FROM bots WHERE owner_user_id=? AND archived_at IS NULL ORDER BY position, created_at, id')
      .all(owner) as unknown as BotRow[];
    return rows.map((row): BotListItem => {
      const node = getDb().prepare(`SELECT n.* FROM nodes n JOIN workspaces w ON w.id=n.workspace_id
        WHERE n.id=? AND n.bot_id=? AND n.purged_at IS NULL AND ${ownerMatchSql()}`)
        .get(row.main_node_id, row.id, ...ownerMatchParams(owner)) as unknown as ReturnType<typeof getNode>;
      const message = node ? getDb().prepare(`SELECT content, role, created_at FROM messages
        WHERE node_id=? AND role IN ('assistant','user') AND length(trim(content))>0
        ORDER BY CASE role WHEN 'assistant' THEN 0 ELSE 1 END, seq DESC, created_at DESC LIMIT 1`)
        .get(node.id) as { content: string; role: string; created_at: number } | undefined : undefined;
      // Tasks the owner can still see: the joins hide a task whose row or database is gone.
      const liveTasks = `FROM bot_tasks t JOIN workspaces w ON w.id=t.workspace_id
        JOIN page_databases d ON d.id=t.database_id AND d.workspace_id=t.workspace_id AND d.owner_user_id=t.owner_user_id
        JOIN page_database_rows r ON r.database_id=t.database_id AND r.id=t.row_id
        WHERE t.bot_id=? AND t.owner_user_id=? AND d.deleted_at IS NULL AND ${ownerMatchSql()}`;
      const counts = getDb().prepare(`SELECT
        COALESCE(SUM(t.state IN ('waiting_user','failed')),0) AS pending,
        COALESCE(SUM(t.state IN ('running','asking_bot')),0) AS running,
        MAX(t.updated_at) AS active_at ${liveTasks}`)
        .get(row.id, owner, ...ownerMatchParams(owner)) as { pending: number; running: number; active_at: number | null };
      // What waits on the user comes first: a pending request, then a failure; the newest change of each.
      const attention = counts.pending > 0 ? getDb().prepare(`SELECT t.state, t.request, t.error, t.ended_at, t.updated_at,
        CASE WHEN json_type(r.values_json,'$.task')='text' THEN json_extract(r.values_json,'$.task') ELSE t.title END AS title
        ${liveTasks} AND t.state IN ('waiting_user','failed')
        ORDER BY CASE t.state WHEN 'waiting_user' THEN 0 ELSE 1 END, t.updated_at DESC LIMIT 1`)
        .get(row.id, owner, ...ownerMatchParams(owner)) as
        { state: 'waiting_user' | 'failed'; request: string | null; error: string | null; ended_at: number | null; updated_at: number; title: string } | undefined
        : undefined;
      const lastMessageAt = node ? (getDb().prepare('SELECT MAX(created_at) AS at FROM messages WHERE node_id=?')
        .get(node.id) as { at: number | null }).at : null;
      const active = node && getDb().prepare("SELECT 1 FROM turns WHERE node_id=? AND status='active' LIMIT 1").get(node.id);
      return { ...dto(row), pendingCount: counts.pending, running: counts.running > 0 || !!active,
        unread: !!node && (node.completion_seq ?? 0) > (node.seen_completion_seq ?? 0),
        preview: attention ? attentionPreview(attention) : message ? { kind: 'reply', text: message.content,
          at: message.created_at, by: message.role === 'assistant' ? 'bot' : 'user' } : null,
        lastActivityAt: Math.max(row.created_at, lastMessageAt ?? 0, counts.active_at ?? 0) };
    });
  },
  async create(owner, input) {
    const valid = validateBotInput(input);
    validateReferences(owner, valid.defaultWorkspaceId, valid.readExclusions);
    uniqueName(owner, valid.name);
    const runtime = await newProfile(valid.runtime);
    return runInTransaction(() => insert(owner, { ...valid, runtime }));
  },
  update(owner, id, input) {
    return runInTransaction(() => {
      const previous = requiredRow(owner, id);
      if (!Number.isSafeInteger(input.expectRevision) || input.expectRevision !== previous.revision) {
        throw new BotError('conflict', 'Bot settings changed; reload them');
      }
      if (previous.builtin && ((input.name !== undefined && input.name !== previous.name)
        || input.shape !== undefined || input.color !== undefined)) {
        throw new BotError('forbidden', 'The built-in Bot identity is fixed');
      }
      const current = dto(previous);
      const valid = validateBotInput({ ...current, ...input,
        shape: previous.builtin ? 'circle' : input.shape !== undefined ? input.shape : current.shape,
        color: previous.builtin ? 'c1' : input.color !== undefined ? input.color : current.color,
      } as BotCreateInput);
      const memory = input.memory !== undefined ? input.memory : previous.memory;
      validateBotInput({ ...valid, memory });
      validateReferences(owner, valid.defaultWorkspaceId, valid.readExclusions, id);
      uniqueName(owner, valid.name, id);
      if (input.runtime !== undefined && !getRuntime(valid.runtime.runtimeId)) throw new BotError('unavailable', 'Bot runtime is not available');
      const changed = getDb().prepare(`UPDATE bots SET name=?, name_key=?, role_text=?, shape=?, color=?,
        default_workspace_id=?, runtime_profile=?, permission_tier=?, memory_mode=?, memory=?, read_exclusions=?,
        revision=revision+1, updated_at=? WHERE id=? AND owner_user_id=? AND revision=? AND archived_at IS NULL`)
        .run(valid.name, botNameKey(valid.name), valid.role, previous.builtin ? 'michi' : valid.shape,
          previous.builtin ? null : valid.color, valid.defaultWorkspaceId, JSON.stringify(valid.runtime),
          valid.permissionTier, valid.memoryMode, memory, JSON.stringify(valid.readExclusions), Date.now(), id, owner, input.expectRevision);
      if (changed.changes !== 1) throw new BotError('conflict', 'Bot settings changed; reload them');
      if (valid.name !== previous.name) refreshBotOption(owner, id, valid.name);
      // D1: every conversation of the Bot follows its settings from its next
      // message. A task with open work finishes on what it started with and
      // follows when that episode ends (tasks.ts, followBotSettings).
      for (const nodeId of botNodesFollowingNow(owner, id)) {
        if (input.runtime !== undefined) queueBotProfileChange(nodeId, valid.runtime);
        if (input.permissionTier !== undefined) writeBotPermission(nodeId, valid.permissionTier);
      }
      botEvents.publish(owner, { change: 'bot', botId: id, workspaceId: valid.defaultWorkspaceId });
      return dto(requiredRow(owner, id));
    });
  },
  archive(owner, id) {
    return runInTransaction(() => {
      const row = requiredRow(owner, id);
      if (row.builtin) throw new BotError('forbidden', 'The built-in Bot cannot be archived');
      const now = Date.now();
      getDb().prepare('UPDATE bots SET archived_at=?, updated_at=?, revision=revision+1 WHERE id=? AND owner_user_id=?')
        .run(now, now, id, owner);
      botEvents.publish(owner, { change: 'bot', botId: id, workspaceId: row.default_workspace_id ?? '' });
      return dto({ ...row, archived_at: now, updated_at: now, revision: row.revision + 1 });
    });
  },
  async ensureBuiltin(owner, workspaceId) {
    const existing = () => getDb().prepare('SELECT * FROM bots WHERE owner_user_id=? AND builtin=1')
      .get(owner) as BotRow | undefined;
    const found = existing();
    if (found?.main_node_id && getNode(found.main_node_id)) return dto(found);
    const userId = process.env.MICHI_CLOUD === '1' ? owner : undefined;
    const runtimeId = getAgentConfig(userId).runtime;
    const runtime = getRuntime(runtimeId);
    if (!runtime) throw new BotError('unavailable', 'Default chat runtime is not available');
    const defaults = resolveRuntimeProfile(runtimeId, runtime.capabilities.providerModels, {}, userId);
    const profile = await resolveNewThreadProfile(runtime, defaults);
    return runInTransaction(() => {
      const row = existing();
      if (row) {
        if (!row.main_node_id || !getNode(row.main_node_id)) {
          createMain(row, workspaceFor(owner, row.default_workspace_id ?? workspaceId));
          botEvents.publish(owner, { change: 'bot', botId: row.id, workspaceId: row.default_workspace_id ?? workspaceId });
        }
        return dto(existing()!);
      }
      if (!profile.modelId) throw new BotError('unavailable', 'Default chat model is not available');
      return insert(owner, { name: 'Michi', role: 'Talks about anything and finds the right Bot for you.',
        shape: 'circle', color: 'c1', runtime: { runtimeId, ...profile, modelId: profile.modelId },
        permissionTier: BOT_DEFAULT_PERMISSION_TIER, memoryMode: BOT_DEFAULT_MEMORY_MODE, defaultWorkspaceId: workspaceId, readExclusions: [] }, true);
    });
  },
};

export const botNodes: BotNodeResolver = {
  bindingForNode(nodeId, owner): BotCaller | null {
    const binding = getNodeSessionBinding(nodeId, owner);
    if (!binding) return null;
    const node = getNode(binding.nodeId);
    if (!node?.bot_id) return null;
    workspaceFor(owner, node.workspace_id);
    const bot = rowFor(owner, node.bot_id);
    if (!bot) return null;
    let role: BotCaller['role'] = node.id === bot.main_node_id ? 'main' : 'branch';
    let task: BotCaller['task'] = null;
    if (role !== 'main') {
      const visited = new Set<string>();
      let ancestor: ReturnType<typeof getNode> = node;
      while (ancestor && ancestor.bot_id === bot.id && !visited.has(ancestor.id)) {
        visited.add(ancestor.id);
        const row = getDb().prepare(`SELECT workspace_id, database_id, row_id FROM bot_tasks
          WHERE session_node_id=? AND bot_id=? AND owner_user_id=? AND workspace_id=?`)
          .get(ancestor.id, bot.id, owner, node.workspace_id) as
          { workspace_id: string; database_id: string; row_id: string } | undefined;
        if (row) {
          task = { workspaceId: row.workspace_id, databaseId: row.database_id, rowId: row.row_id };
          if (ancestor.id === node.id) role = 'task';
          break;
        }
        ancestor = ancestor.parent_node_id ? getNode(ancestor.parent_node_id) : null;
        if (ancestor?.workspace_id !== node.workspace_id) break;
      }
    }
    const active = getDb().prepare("SELECT turn_id FROM turns WHERE node_id=? AND status='active' ORDER BY started_at DESC LIMIT 1")
      .get(node.id) as { turn_id: string } | undefined;
    return { botId: bot.id, role, task, ownerUserId: owner, workspaceId: node.workspace_id, nodeId: node.id, turnId: active?.turn_id ?? null };
  },
};
