import {
  BOT_APPROVAL_VERDICTS, clipCodePoints,
  type ApprovalCall, type BotApprovalVerdict, type BotPermissionTier, type BotTaskRef,
  type PermissionOption, type UserInputQuestion,
} from 'michi-shared';
import { callConsequence, type CallVerdict } from '../../agents/callConsequence';
import { getDb, isDbOpen, runInTransaction } from '../db';
import { botServices } from './index';
import { BotError, type BotCaller, type BotServices, type BotWakeService } from './contract';
import { botWakes } from './wakes';
import { onWakeOwed, onWakeSettled } from '../wakes/wakeStore';
import { requestAgentOwnerOrNull } from '../agentOwner';

export interface BotApprovalAction extends ApprovalCall {
  command: string;
  cwd: string;
  /** Host approval cards retain their original questions and choice labels. */
  questions?: UserInputQuestion[];
}

export interface BotApprovalReview {
  owner: string;
  id: string;
  task: BotTaskRef;
  botId: string;
  nodeId: string;
  turnId: string;
  requestId: number;
  channel: 'permission' | 'user_input';
  action: BotApprovalAction;
  options: PermissionOption[];
  consequence: CallVerdict;
  egress: boolean;
  tier: BotPermissionTier;
  state: 'pending' | 'recommended' | 'answered' | 'stale';
  judgment: BotApprovalVerdict | null;
  reason: string | null;
  reviewTurnId: string | null;
  createdAt: number;
}

interface ReviewRow {
  owner_user_id: string; interaction_id: string; workspace_id: string; bot_id: string;
  database_id: string; row_id: string; node_id: string; turn_id: string; request_id: number;
  channel: BotApprovalReview['channel']; action: string; options: string; verdict: string; egress: number;
  tier: BotPermissionTier; state: BotApprovalReview['state']; judgment: BotApprovalVerdict | null;
  reason: string | null; review_turn_id: string | null; created_at: number;
}
function review(row: ReviewRow): BotApprovalReview {
  return {
    owner: row.owner_user_id, id: row.interaction_id,
    task: { workspaceId: row.workspace_id, databaseId: row.database_id, rowId: row.row_id },
    botId: row.bot_id, nodeId: row.node_id, turnId: row.turn_id, requestId: row.request_id, channel: row.channel,
    action: JSON.parse(row.action), options: JSON.parse(row.options), consequence: JSON.parse(row.verdict),
    egress: row.egress === 1, tier: row.tier, state: row.state, judgment: row.judgment, reason: row.reason,
    reviewTurnId: row.review_turn_id, createdAt: row.created_at,
  };
}

/** The runtime adapter checks the exact turn and interaction immediately before answering. */
export interface BotApprovalAnswerPort {
  pending(review: BotApprovalReview): boolean;
  answer(review: BotApprovalReview, optionId: string | null): { ok: boolean; error?: string };
}

export const permissionInteractionId = (turnId: string, requestId: number): string =>
  `permission:${turnId}:${requestId}`;

/** Positive recognition only: a classifier's "local" does not itself prove reversibility. */
export function botMayApprove(tier: BotPermissionTier, action: BotApprovalAction, verdict: CallVerdict): boolean {
  if (verdict.consequence === 'egress') return false;
  if (tier === 'trust' || tier === 'yolo') return true;
  if (tier !== 'approve_for_me') return false;
  if (verdict.consequence === 'read') return true;
  if (verdict.consequence !== 'local') return false;
  // Test/build commands have replaceable output. Unrecognized scripts, deletes,
  // credential access and other ambiguous actions remain the person's decision.
  return /^(?:npm (?:test|run (?:test|build|lint|typecheck))|(?:cargo|go) test|pytest|python(?:3)? -m pytest|node --test)(?:\s|$)/.test(action.command)
    && !/[;&|`$<>\n\r]/.test(action.command);
}

export class BotApprovalService {
  constructor(private readonly configuredServices?: BotServices, private readonly configuredWakes?: BotWakeService) {}
  get services(): BotServices { return this.configuredServices ?? botServices; }
  get wakes(): BotWakeService { return this.configuredWakes ?? botWakes; }

  get(owner: string, id: string): BotApprovalReview | null {
    if (!isDbOpen()) return null;
    const row = getDb().prepare('SELECT * FROM bot_approval_reviews WHERE owner_user_id=? AND interaction_id=?')
      .get(owner, id) as ReviewRow | undefined;
    return row ? review(row) : null;
  }

  pendingForBot(owner: string, botId: string): BotApprovalReview[] {
    if (!isDbOpen()) return [];
    return (getDb().prepare("SELECT * FROM bot_approval_reviews WHERE owner_user_id=? AND bot_id=? AND state='pending' ORDER BY created_at,interaction_id")
      .all(owner, botId) as unknown as ReviewRow[]).map(review);
  }

  capture(caller: BotCaller, input: {
    id: string; turnId: string; requestId: number; channel: BotApprovalReview['channel'];
    action: BotApprovalAction; options: PermissionOption[];
  }): boolean {
    if (caller.role !== 'task' || !caller.task) return false;
    return runInTransaction(() => {
      const owner = caller.ownerUserId, task = this.services.tasks.get(owner, caller.task!);
      const bot = this.services.registry.get(owner, caller.botId);
      if (!bot || !task || task.botId !== caller.botId || task.sessionNodeId !== caller.nodeId
        || task.ref.workspaceId !== caller.workspaceId || !['running', 'asking_bot', 'waiting_user'].includes(task.state)) return false;
      const prior = this.get(owner, input.id);
      if (prior) {
        if (prior.botId !== caller.botId || prior.nodeId !== caller.nodeId || prior.turnId !== input.turnId
          || prior.requestId !== input.requestId) throw new BotError('conflict', 'This interaction already belongs to another request.');
        return true;
      }
      if (task.request) {
        const previous = this.get(owner, task.request.id);
        if (!previous) throw new BotError('conflict', 'The task already has another pending card.');
        this.finish(previous, 'stale', 'Superseded', 'system');
      }
      const verdict = callConsequence({ toolName: input.action.toolName, input: input.action.input,
        kind: input.action.kind, hostTool: input.channel === 'user_input' });
      const now = Date.now();
      getDb().prepare(`INSERT INTO bot_approval_reviews(owner_user_id,interaction_id,workspace_id,bot_id,database_id,row_id,
        node_id,turn_id,request_id,channel,action,options,verdict,egress,tier,state,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?)`).run(
        owner, input.id, caller.workspaceId, caller.botId, task.ref.databaseId, task.ref.rowId, caller.nodeId,
        input.turnId, input.requestId, input.channel, JSON.stringify(input.action), JSON.stringify(input.options),
        JSON.stringify(verdict), verdict.consequence === 'egress' ? 1 : 0, bot.permissionTier, now, now,
      );
      this.services.steps.waitOn(owner, task.ref, input.id);
      this.services.tasks.transition(owner, task.ref, {
        state: 'asking_bot', by: 'system', request: {
          id: input.id, kind: 'approval', short: clipCodePoints(input.action.toolName, 30), since: now,
          approval: { command: input.action.command, cwd: input.action.cwd },
        },
      });
      const off = onWakeOwed(wake => {
        if (requestAgentOwnerOrNull(wake.ownerUserId) === owner && wake.targetNodeId === bot.mainNodeId) {
          getDb().prepare('UPDATE bot_approval_reviews SET wake_id=? WHERE owner_user_id=? AND interaction_id=?')
            .run(wake.id, owner, input.id);
        }
      });
      try {
        this.wakes.owe(owner, caller.botId, { key: `approval:${input.id}`, reason: 'approval', task: task.ref, requestId: input.id });
      } finally { off(); }
      return true;
    });
  }

  private finish(item: BotApprovalReview, state: 'answered' | 'stale', conclusion: string, by: 'bot' | 'user' | 'system'): void {
    getDb().prepare('UPDATE bot_approval_reviews SET state=?,updated_at=? WHERE owner_user_id=? AND interaction_id=?')
      .run(state, Date.now(), item.owner, item.id);
    const task = this.services.tasks.get(item.owner, item.task);
    if (task?.request?.id !== item.id || !['asking_bot', 'waiting_user'].includes(task.state)) return;
    this.services.steps.answer(item.owner, item.task, item.id, conclusion, by === 'user' ? 'user' : 'bot');
    this.services.tasks.transition(item.owner, item.task, { state: 'running', request: null, by });
  }

  resolved(owner: string, nodeId: string, turnId: string, requestId: number, channel: BotApprovalReview['channel']): void {
    if (!isDbOpen()) return;
    runInTransaction(() => {
      const row = getDb().prepare(`SELECT * FROM bot_approval_reviews WHERE owner_user_id=? AND node_id=? AND turn_id=?
        AND request_id=? AND channel=? AND state IN ('pending','recommended')`)
        .get(owner, nodeId, turnId, requestId, channel) as ReviewRow | undefined;
      if (row) this.finish(review(row), 'answered', 'Answered', 'user');
    });
  }

  judge(caller: BotCaller, id: string, verdict: BotApprovalVerdict, reason: string, port: BotApprovalAnswerPort): void {
    if (caller.role !== 'main') throw new BotError('layer', 'judge_approval is available only in the Bot main chat.');
    if (!BOT_APPROVAL_VERDICTS.includes(verdict) || !reason.trim() || [...reason].length > 240) {
      throw new BotError('invalid', 'Supply a valid verdict and a short reason (1–240 characters).');
    }
    runInTransaction(() => {
      const item = this.get(caller.ownerUserId, id);
      if (!item || item.botId !== caller.botId) throw new BotError('forbidden', 'This approval does not belong to this Bot.');
      const bot = this.services.registry.get(caller.ownerUserId, caller.botId);
      const task = this.services.tasks.get(item.owner, item.task);
      if (!bot || bot.mainNodeId !== caller.nodeId || item.state !== 'pending' || task?.request?.id !== id
        || !['asking_bot', 'waiting_user'].includes(task.state)
        || task.botId !== caller.botId || task.sessionNodeId !== item.nodeId || !port.pending(item)) {
        throw new BotError('conflict', 'This approval is no longer pending in its original turn.');
      }
      if (verdict === 'approve' && (item.egress || !botMayApprove(item.tier, item.action, item.consequence)
        || !botMayApprove(bot.permissionTier, item.action, item.consequence))) {
        throw new BotError('forbidden', 'This action requires the person’s approval; the Bot can only recommend.');
      }
      if (verdict === 'recommend_allow' || verdict === 'recommend_deny') {
        getDb().prepare("UPDATE bot_approval_reviews SET state='recommended',judgment=?,reason=?,updated_at=? WHERE owner_user_id=? AND interaction_id=?")
          .run(verdict, reason.trim(), Date.now(), item.owner, id);
        this.services.tasks.transition(item.owner, item.task, {
          state: 'waiting_user', by: 'bot', request: { ...task.request!, approval: {
            command: item.action.command, cwd: item.action.cwd, recommendation: verdict, reason: reason.trim(),
          } },
        });
        return;
      }
      const option = item.options.find(option => !option.disabled && option.kind === (verdict === 'approve' ? 'allow_once' : 'reject_once'));
      if (!option && (verdict === 'approve' || item.channel !== 'permission')) {
        throw new BotError('conflict', 'The original request has no matching single-use option.');
      }
      this.finish(item, 'answered', verdict === 'approve' ? 'Approved' : 'Blocked', 'bot');
      getDb().prepare('UPDATE bot_approval_reviews SET judgment=?,reason=? WHERE owner_user_id=? AND interaction_id=?')
        .run(verdict, reason.trim(), item.owner, id);
      const result = port.answer(item, option?.optionId ?? null);
      if (!result.ok) throw new BotError('conflict', result.error ?? 'The original request is no longer pending.');
    });
  }

  /** Only the reviews actually supplied to this main turn are claimed. */
  claim(owner: string, ids: readonly string[], turnId: string): void {
    runInTransaction(() => {
      for (const id of ids) getDb().prepare(`UPDATE bot_approval_reviews SET review_turn_id=?,updated_at=?
        WHERE owner_user_id=? AND interaction_id=? AND state='pending' AND review_turn_id IS NULL`)
        .run(turnId, Date.now(), owner, id);
    });
  }

  fallback(owner: string, id: string): void {
    runInTransaction(() => {
      const item = this.get(owner, id);
      if (!item || item.state !== 'pending') return;
      const task = this.services.tasks.get(owner, item.task);
      if (task?.request?.id !== id) return;
      getDb().prepare("UPDATE bot_approval_reviews SET state='recommended',updated_at=? WHERE owner_user_id=? AND interaction_id=?")
        .run(Date.now(), owner, id);
      this.services.tasks.transition(owner, item.task, { state: 'waiting_user', by: 'system', request: task.request });
    });
  }

  turnEnded(owner: string, nodeId: string, turnId: string): void {
    if (!isDbOpen()) return;
    runInTransaction(() => {
      const rows = getDb().prepare(`SELECT * FROM bot_approval_reviews WHERE owner_user_id=?
        AND ((review_turn_id=? AND state='pending') OR (node_id=? AND turn_id=? AND state IN ('pending','recommended')))`)
        .all(owner, turnId, nodeId, turnId) as unknown as ReviewRow[];
      for (const row of rows) {
        const item = review(row);
        if (item.nodeId === nodeId && item.turnId === turnId) this.finish(item, 'stale', 'Turn ended', 'system');
        else this.fallback(owner, item.id);
      }
    });
  }

  wakeUndeliverable(wakeId: string): void {
    if (!isDbOpen()) return;
    const rows = getDb().prepare("SELECT owner_user_id,interaction_id FROM bot_approval_reviews WHERE wake_id=? AND state='pending'")
      .all(wakeId) as Array<{ owner_user_id: string; interaction_id: string }>;
    for (const row of rows) this.fallback(row.owner_user_id, row.interaction_id);
  }
}

export const botApprovals = new BotApprovalService();
onWakeSettled((wake, outcome) => {
  if (outcome.kind === 'undeliverable' || outcome.kind === 'withdrawn') botApprovals.wakeUndeliverable(wake.id);
});
