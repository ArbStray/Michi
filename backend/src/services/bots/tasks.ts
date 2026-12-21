import { randomUUID } from 'node:crypto';
import {
  BOT_LIMITS, BOT_TASK_COLUMN_ID, codePoints, isBotTaskOpen, nodePermissionForTier, taskStatusForBotState,
  type BotLedgerKind, type BotTaskDto, type BotTaskParentMessage, type BotTaskRef, type BotTaskState,
} from 'michi-shared';
import { getDb, runInTransaction } from '../db';
import { getWorkspace } from '../dbRepository';
import { ensureDurableGraphNode } from '../graphCommands';
import { openTaskDatabase } from '../pages/taskDatabase';
import { getDatabase } from '../pages/repository';
import { projectBotTaskStatus, withBotOption, writeBotTaskDatabase } from '../pages/botTasks';
import { sameCanonical } from '../pages/canonicalJson';
import { BotError, type BotTaskService, type BotTaskTransition, type OpenTaskInput } from './contract';
import { botSteps } from './steps';
import { botLedger } from './ledger';
import { followBotSettings } from './registry/settings';
import { liveBot, liveWorkspace, publishTask, requireTask, runtimeProfile, taskRecord, taskRef, type TaskRecord } from './tasks/store';

const stopHooks = new Set<(ownerUserId: string, task: BotTaskDto) => void>();
/** Hooks synchronously request cancellation; runtime cleanup can finish independently. */
export function onStopRequested(hook: (ownerUserId: string, task: BotTaskDto) => void): () => void {
  stopHooks.add(hook);
  return () => { stopHooks.delete(hook); };
}

/** Rename every live task database option where this Bot already appears. */
export function refreshBotOption(owner: string, botId: string, name: string): void {
  runInTransaction(() => {
    liveBot(owner, botId);
    const databases = getDb().prepare(`SELECT id,workspace_id FROM page_databases WHERE owner_user_id=? AND role='tasks' AND deleted_at IS NULL`)
      .all(owner) as Array<{ id: string; workspace_id: string }>;
    for (const database of databases) {
      // A rename must not mutate an archived workspace.
      try { liveWorkspace(owner, database.workspace_id); } catch (e) { if (e instanceof BotError) continue; throw e; }
      const current = getDatabase(database.id, owner);
      if (current.columns.find(c => c.id === BOT_TASK_COLUMN_ID)?.options?.some(o => o.value === botId)) {
        writeBotTaskDatabase(owner, database.id, db => withBotOption(db, botId, name));
      }
    }
  });
}
function dto(owner: string, row: TaskRecord): BotTaskDto {
  const ref = taskRef(row), database = getDatabase(row.database_id, owner);
  const cells = database.rows.find(r => r.id === row.row_id)!;
  const threads = Array.isArray(cells.values.threads) ? cells.values.threads as string[] : [];
  return {
    ref, rev: cells.rev, botId: row.bot_id, sessionNodeId: row.session_node_id ?? '',
    title: typeof cells.values.task === 'string' ? cells.values.task : row.title, goal: row.goal,
    state: row.state, status: typeof cells.values.status === 'string' ? cells.values.status : '',
    origin: row.origin, requesterBotId: row.requester_bot_id, replyTo: row.reply_to ? JSON.parse(row.reply_to) : null,
    parentMessage: row.parent_message ? JSON.parse(row.parent_message) : null,
    steps: botSteps.list(owner, ref), request: row.request ? JSON.parse(row.request) : null, result: row.result, error: row.error,
    conversationIds: [...new Set([...(row.session_node_id ? [row.session_node_id] : []), ...threads])],
    startedAt: row.started_at, endedAt: row.ended_at, updatedAt: row.updated_at,
  };
}
/**
 * The reply that dispatched a task: the assistant message of the dispatching
 * turn. Recorded only when that turn runs in a live conversation of the
 * dispatching Bot in one of the owner's live workspaces; null otherwise, so a
 * task never points into a conversation its owner cannot open.
 */
function parentMessageOf(owner: string, dispatcherBotId: string, from: OpenTaskInput['dispatchedFrom']): BotTaskParentMessage | null {
  if (!from?.nodeId || !from.turnId) return null;
  const row = getDb().prepare(`SELECT t.assistant_message_id, n.workspace_id FROM turns t JOIN nodes n ON n.id=t.node_id
    WHERE t.turn_id=? AND t.node_id=? AND n.bot_id=? AND n.deleted_at IS NULL AND n.purged_at IS NULL`)
    .get(from.turnId, from.nodeId, dispatcherBotId) as { assistant_message_id: string; workspace_id: string } | undefined;
  if (!row?.assistant_message_id) return null;
  try { liveWorkspace(owner, row.workspace_id); } catch (error) {
    if (error instanceof BotError) return null;
    throw error;
  }
  return { nodeId: from.nodeId, messageId: row.assistant_message_id };
}
const transitions: Record<BotTaskState, readonly BotTaskState[]> = {
  idle: ['running', 'done', 'stopped'],
  running: ['asking_bot', 'waiting_user', 'done', 'failed', 'stopped'],
  asking_bot: ['running', 'waiting_user', 'failed', 'stopped', 'done'],
  waiting_user: ['running', 'failed', 'stopped', 'done'],
  done: ['running'],
  failed: ['running', 'done', 'stopped'],
  stopped: ['running', 'done'],
};
const transitionLedgerKinds: Partial<Record<BotTaskState, BotLedgerKind>> = {
  waiting_user: 'needs_you', asking_bot: 'needs_bot', failed: 'failed', stopped: 'stopped', done: 'done',
};
function move(owner: string, ref: BotTaskRef, next: BotTaskTransition, result?: string | null, kindOverride?: BotLedgerKind): BotTaskDto {
  const current = requireTask(owner, ref);
  if (current.state !== next.state && !transitions[current.state].includes(next.state)) {
    throw new BotError('invalid', `Cannot move task from ${current.state} to ${next.state}`);
  }
  const waiting = next.state === 'asking_bot' || next.state === 'waiting_user';
  const request = waiting ? (next.request === undefined ? current.request : next.request ? JSON.stringify(next.request) : null) : null;
  if (waiting && !request) throw new BotError('invalid', 'A waiting task needs a request with a stable id');
  if (next.request && (!next.request.id.trim() || !next.request.short.trim() ||
    !['choice', 'approval'].includes(next.request.kind) || !Number.isSafeInteger(next.request.since))) {
    throw new BotError('invalid', 'Invalid task request');
  }
  const error = next.state === 'failed' ? next.error ?? current.error : null;
  if (next.state === 'failed' && !error?.trim()) throw new BotError('invalid', 'A failed task needs an error');
  if (current.state === next.state && sameCanonical(current.request ? JSON.parse(current.request) : null, request ? JSON.parse(request) : null) &&
    current.error === error) return dto(owner, current);
  const continuing = next.state === 'running' && ['idle', 'done', 'failed', 'stopped'].includes(current.state);
  if (next.state === 'running' && !continuing && getDb().prepare(
    "SELECT 1 FROM task_steps WHERE database_id=? AND row_id=? AND status='waiting'",
  ).get(ref.databaseId, ref.rowId)) throw new BotError('invalid', 'Answer the waiting step before continuing');
  const boundary = continuing
    ? (getDb().prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM task_steps WHERE database_id=? AND row_id=?')
      .get(ref.databaseId, ref.rowId) as { seq: number }).seq : current.episode_step_seq;
  if (continuing) {
    // Stop/failure preserves unfinished history; a new episode retires it
    // without turning it into evidence for the new completion.
    getDb().prepare("UPDATE task_steps SET status='done',result=NULL,closed_by='system',updated_at=? WHERE database_id=? AND row_id=? AND status<>'done'")
      .run(Date.now(), ref.databaseId, ref.rowId);
  }
  const terminal = ['done', 'failed', 'stopped'].includes(next.state), now = Date.now();
  getDb().prepare(`UPDATE bot_tasks SET state=?,request=?,error=?,result=?,ended_at=?,updated_at=MAX(updated_at+1,?),
    transition_seq=transition_seq+1,episode_step_seq=? WHERE database_id=? AND row_id=?`)
    .run(next.state, request, error, next.state === 'done' ? result ?? current.result : continuing ? null : current.result,
      terminal ? now : null, now, boundary, ref.databaseId, ref.rowId);
  projectBotTaskStatus(owner, ref.databaseId, ref.rowId, taskStatusForBotState(next.state), next.by === 'user' ? 'user' : 'agent');
  // The episode is over: its session takes settings saved while it ran from its next message.
  if (terminal) followBotSettings(current.session_node_id, current.bot_id);
  const updated = requireTask(owner, ref);
  const kind = kindOverride ?? transitionLedgerKinds[next.state];
  if (kind) botLedger.append(owner, {
    botId: current.bot_id, workspaceId: ref.workspaceId, kind, task: ref, nodeId: current.session_node_id,
    requestId: next.request?.id ?? (request ? JSON.parse(request).id as string : null),
    text: next.state === 'failed' ? error! : waiting ? (JSON.parse(request!) as { short: string }).short : updated.result ?? current.title,
    eventKey: `task:${ref.databaseId}:${ref.rowId}:transition:${updated.transition_seq}`,
  });
  publishTask(owner, updated);
  return dto(owner, updated);
}
function checkRev(task: BotTaskDto, expectRev?: number): void {
  if (expectRev !== undefined && (!Number.isSafeInteger(expectRev) || expectRev !== task.rev)) {
    throw new BotError('conflict', 'Task row revision changed; reload the task');
  }
}

export const botTasks: BotTaskService = {
  async openTask(owner, input) {
    return runInTransaction(() => {
      const bot = liveBot(owner, input.botId);
      if (!input.operationId.trim()) throw new BotError('invalid', 'operationId is required');
      const prior = getDb().prepare('SELECT * FROM bot_tasks WHERE owner_user_id=? AND operation_id=?').get(owner, input.operationId) as TaskRecord | undefined;
      if (prior) {
        if (prior.bot_id !== input.botId) throw new BotError('conflict', 'operationId already belongs to another Bot');
        return dto(owner, requireTask(owner, taskRef(prior)));
      }
      if (!input.title.trim() || codePoints(input.title) > BOT_LIMITS.taskTitle || codePoints(input.goal) > BOT_LIMITS.taskGoal ||
        !['bot', 'handoff', 'routine', 'user'].includes(input.origin)) throw new BotError('invalid', 'Invalid task title, goal or origin');
      if (!bot.default_workspace_id) throw new BotError('not_found', 'Bot has no default workspace');
      liveWorkspace(owner, bot.default_workspace_id);
      if (input.origin === 'handoff' && (!input.requesterBotId || !input.replyTo)) throw new BotError('invalid', 'A handoff needs its requester and replyTo');
      if (input.requesterBotId) liveBot(owner, input.requesterBotId);
      if (input.replyTo) {
        const replyBot = liveBot(owner, input.replyTo.botId);
        if (replyBot.id !== input.requesterBotId) throw new BotError('invalid', 'replyTo must belong to the requester');
        const node = getDb().prepare('SELECT workspace_id,bot_id,deleted_at,purged_at FROM nodes WHERE id=?').get(input.replyTo.nodeId) as
          { workspace_id: string; bot_id: string | null; deleted_at: number | null; purged_at: number | null } | undefined;
        if (!node || node.bot_id !== replyBot.id || node.deleted_at !== null || node.purged_at !== null) throw new BotError('not_found', 'Reply conversation not found');
        liveWorkspace(owner, node.workspace_id);
        if (input.replyTo.task) {
          const target = requireTask(owner, input.replyTo.task);
          const inTaskTree = getDb().prepare(`SELECT 1 FROM nodes session JOIN nodes reply ON reply.tree_id=session.tree_id
            WHERE session.id=? AND reply.id=?`).get(target.session_node_id, input.replyTo.nodeId);
          if (target.bot_id !== replyBot.id || !inTaskTree) throw new BotError('invalid', 'Reply task does not match conversation');
        }
      }
      const workspace = getWorkspace(bot.default_workspace_id)!;
      const now = Date.now(), nodeId = `n-${randomUUID()}`, treeId = `t-${randomUUID()}`, rowId = `row-${randomUUID()}`;
      const { database } = openTaskDatabase({ workspaceId: workspace.id, ownerUserId: owner });
      ensureDurableGraphNode({
        workspace: { id: workspace.id, name: workspace.name, cwd: workspace.cwd, createdAt: workspace.created_at, activeTreeId: workspace.active_tree_id },
        tree: { id: treeId, rootNodeId: nodeId, name: null, lastActiveAt: now, createdAt: now },
        node: { id: nodeId, treeId, parentNodeId: null, kind: 'chat', title: input.title, createdAt: now },
        edges: [], ownerUserId: owner,
      });
      const profile = runtimeProfile(bot), permission = nodePermissionForTier(bot.permission_tier);
      getDb().prepare(`UPDATE nodes SET bot_id=?,runtime_id=?,provider_id=?,model_id=?,reasoning=?,permission_mode=?,permission_approve_for_me=? WHERE id=?`)
        .run(bot.id, profile.runtimeId, profile.providerId ?? null, profile.modelId, profile.reasoning ?? null, permission.mode, permission.approveForMe ? 1 : 0, nodeId);
      const state = input.origin === 'user' ? 'idle' : 'running';
      writeBotTaskDatabase(owner, database.id, db => ({
        ...withBotOption(db, bot.id, bot.name), rows: [...db.rows, {
          id: rowId, position: (Math.max(-1, ...db.rows.map(r => r.position))) + 1,
          values: { task: input.title, status: taskStatusForBotState(state), [BOT_TASK_COLUMN_ID]: bot.id, threads: [nodeId], next: '' },
          rev: 1, edited: {}, bodyEditedAt: null, updatedAt: now,
        }],
      }));
      const parentMessage = parentMessageOf(owner, input.requesterBotId ?? bot.id, input.dispatchedFrom);
      getDb().prepare(`INSERT INTO bot_tasks(database_id,row_id,owner_user_id,workspace_id,bot_id,session_node_id,title,goal,state,origin,
        requester_bot_id,reply_to,parent_message,operation_id,started_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(database.id, rowId, owner, workspace.id, bot.id, nodeId, input.title, input.goal, state, input.origin,
          input.requesterBotId ?? null, input.replyTo ? JSON.stringify(input.replyTo) : null,
          parentMessage ? JSON.stringify(parentMessage) : null, input.operationId, now, now);
      const ref = { workspaceId: workspace.id, databaseId: database.id, rowId };
      const line = { botId: bot.id, workspaceId: workspace.id, task: ref, nodeId, text: input.title };
      botLedger.append(owner, { ...line, kind: 'opened', eventKey: `task:${database.id}:${rowId}:opened` });
      if (input.origin === 'handoff') {
        botLedger.append(owner, { ...line, kind: 'handed_in', eventKey: `task:${database.id}:${rowId}:handed_in` });
        botLedger.append(owner, { ...line, botId: input.requesterBotId!, kind: 'handed_out', eventKey: `task:${database.id}:${rowId}:handed_out` });
      }
      publishTask(owner, requireTask(owner, ref));
      return dto(owner, requireTask(owner, ref));
    });
  },
  get(owner, ref) { const row = taskRecord(owner, ref); return row ? dto(owner, row) : null; },
  getBySessionNode(owner, nodeId) {
    const row = getDb().prepare('SELECT * FROM bot_tasks WHERE owner_user_id=? AND session_node_id=?').get(owner, nodeId) as TaskRecord | undefined;
    return row ? this.get(owner, taskRef(row)) : null;
  },
  listForBot(owner, botId) {
    liveBot(owner, botId);
    const rows = getDb().prepare('SELECT * FROM bot_tasks WHERE owner_user_id=? AND (bot_id=? OR requester_bot_id=?) ORDER BY updated_at DESC')
      .all(owner, botId, botId) as unknown as TaskRecord[];
    const tasks: BotTaskDto[] = [], outgoing: BotTaskDto[] = [];
    for (const row of rows) {
      const task = this.get(owner, taskRef(row)); if (!task) continue;
      if (row.bot_id === botId) tasks.push(task);
      if (row.requester_bot_id === botId && (isBotTaskOpen(row.state) || (row.ended_at !== null && row.ended_at >= Date.now() - BOT_LIMITS.doneWindowMs))) outgoing.push(task);
    }
    return { tasks, outgoing };
  },
  openTasks(owner, botId, limit) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new BotError('invalid', 'Invalid task limit');
    return this.listForBot(owner, botId).tasks.filter(t => isBotTaskOpen(t.state)).slice(0, limit);
  },
  transition(owner, ref, next) {
    if (next.state === 'done') return this.markDone(owner, ref, { result: requireTask(owner, ref).result, by: next.by === 'user' ? 'user' : 'bot' });
    if (next.state === 'stopped') return this.stop(owner, ref);
    return runInTransaction(() => move(owner, ref, next));
  },
  markDone(owner, ref, input) {
    return runInTransaction(() => {
      const current = requireTask(owner, ref), task = dto(owner, current);
      checkRev(task, input.expectRev);
      if (current.state === 'done') return task;
      if (input.result !== null && codePoints(input.result) > BOT_LIMITS.taskResult) throw new BotError('invalid', `result exceeds ${BOT_LIMITS.taskResult} code points`);
      if (input.by === 'bot') {
        if (current.state !== 'running') throw new BotError('invalid', 'Resume the task and resolve its pending request before mark_done');
        if (current.request || task.steps.some(s => s.status === 'waiting')) throw new BotError('invalid', 'Answer the pending request before mark_done');
        if (!input.result?.trim()) throw new BotError('invalid', 'Provide a concise result for mark_done');
        if (!task.steps.some(s => s.seq > current.episode_step_seq && s.status === 'done' && s.result?.trim())) {
          throw new BotError('invalid', 'No finished step in this work episode; use step_start and step_finish with a conclusion before mark_done');
        }
      } else {
        for (const hook of stopHooks) hook(owner, task);
        getDb().prepare("UPDATE task_steps SET status='done',result=NULL,closed_by='user',updated_at=? WHERE database_id=? AND row_id=? AND status='waiting'")
          .run(Date.now(), ref.databaseId, ref.rowId);
      }
      getDb().prepare("UPDATE task_steps SET status='done',closed_by='system',updated_at=? WHERE database_id=? AND row_id=? AND status='running'")
        .run(Date.now(), ref.databaseId, ref.rowId);
      return move(owner, ref, { state: 'done', by: input.by }, input.result, input.by === 'user' ? 'marked_done' : 'done');
    });
  },
  stop(owner, ref) {
    return runInTransaction(() => {
      const task = dto(owner, requireTask(owner, ref));
      if (task.state === 'stopped') return task;
      if (task.state === 'done') throw new BotError('invalid', 'A completed task cannot be stopped');
      for (const hook of stopHooks) hook(owner, task);
      return move(owner, ref, { state: 'stopped', by: 'user' });
    });
  },
};
