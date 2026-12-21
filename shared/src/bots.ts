/**
 * Bots: the shared contract (owner decisions D1–D18, `.contexts/grokbot-bot-structure.md`).
 *
 * A Bot is a long-lived role with one main chat (D1). Each piece of work is a
 * task: one row of the workspace's Pages task database, owned by the Bot,
 * with one task session (a chat) and the branches under it (D2, D14). Every
 * event in a Bot's sessions adds one ledger line (D3). Steps are short
 * milestones a task writes, newest first; the current step is the newest
 * running one, read by the Tasks row, the main-chat receipt and the Pages
 * card alike (D18).
 *
 * Everything here is pure: types, limits, mappings and selectors that the
 * backend, the runtime tools and the frontend share. Behavior lives in
 * backend/src/services/bots/.
 */

// ---------------------------------------------------------------- limits

export const BOT_LIMITS = {
  /** Unicode code points. Names are unique per owner, case-insensitively, so ask_bot and handoff can name a Bot. */
  name: 40,
  role: 2_000,
  memory: 8_000,
  /** step_start text, code points (probe v2: 12). */
  stepText: 12,
  /** step_finish result, code points (probe v2: 18). */
  stepResult: 18,
  /** mark_done result: one or two sentences. */
  taskResult: 600,
  taskTitle: 80,
  taskGoal: 8_000,
  /** One ledger line, code points (D3). */
  ledgerLine: 150,
  /** Ledger lines one turn header carries at most; the rest wait for the next turn or read_ledger. */
  ledgerDelta: 40,
  /** read_ledger page size: default and max. */
  ledgerPage: 20,
  ledgerPageMax: 100,
  /** Open tasks one turn header lists at most. */
  headerOpenTasks: 20,
  /** Panes beside the main chat on desktop (D8). */
  extraPanes: 2,
  /** Done stays in the Tasks panel this long (D15). */
  doneWindowMs: 7 * 24 * 60 * 60 * 1000,
  /** Done in the Tasks panel: first page, then each "Show more" (D15). */
  donePage: 5,
  doneMore: 10,
} as const;

/** Length in Unicode code points, the unit every Bot limit uses. */
export function codePoints(text: string): number {
  let n = 0;
  for (const _ of text) n += 1;
  return n;
}

/** Trim to at most `max` code points; adds no ellipsis (callers that show a cut add their own). */
export function clipCodePoints(text: string, max: number): string {
  if (codePoints(text) <= max) return text;
  return Array.from(text).slice(0, max).join('');
}

// ---------------------------------------------------------------- Bot

export const BOT_SHAPES = ['michi', 'hex', 'diamond', 'triangle', 'circle', 'square'] as const;
export type BotShape = (typeof BOT_SHAPES)[number];

/** Five identity colors; the frontend maps each to a theme token. */
export const BOT_COLORS = ['c1', 'c2', 'c3', 'c4', 'c5'] as const;
export type BotColor = (typeof BOT_COLORS)[number];

/**
 * Approval tier (D16). Ask: the Bot can block or recommend, the user clicks.
 * Approve for me: the Bot approves local actions it can judge. Trust and YOLO
 * keep the chat modes of the same names for local actions. In every tier an
 * outbound action (send, post, publish, push, deploy) goes to the user.
 */
export const BOT_PERMISSION_TIERS = ['ask', 'approve_for_me', 'trust', 'yolo'] as const;
export type BotPermissionTier = (typeof BOT_PERMISSION_TIERS)[number];
/** New Bots, the built-in Michi included, start at Trust (owner 2026-12-18). */
export const BOT_DEFAULT_PERMISSION_TIER: BotPermissionTier = 'trust';

/** The node permission fields a tier maps to (nodes.permission_mode, nodes.permission_approve_for_me). */
export function nodePermissionForTier(tier: BotPermissionTier): { mode: 'ask' | 'trust' | 'yolo'; approveForMe: boolean } {
  switch (tier) {
    case 'ask': return { mode: 'ask', approveForMe: false };
    case 'approve_for_me': return { mode: 'ask', approveForMe: true };
    case 'trust': return { mode: 'trust', approveForMe: false };
    case 'yolo': return { mode: 'yolo', approveForMe: false };
  }
}

/** own: the Bot's own memory text; shared: it reads Michi Memory like any chat. */
export const BOT_MEMORY_MODES = ['own', 'shared'] as const;
export type BotMemoryMode = (typeof BOT_MEMORY_MODES)[number];
/** Memory is not a Bot setting (owner 2026-12-18): every new Bot reads Michi Memory, as the built-in Michi does. */
export const BOT_DEFAULT_MEMORY_MODE: BotMemoryMode = 'shared';

export interface BotRuntimeProfile {
  runtimeId: string;
  providerId?: string | null;
  modelId: string;
  reasoning?: string | null;
}

export interface BotDto {
  id: string;
  name: string;
  role: string;
  shape: BotShape;
  color: BotColor | null;
  /** The built-in Michi Bot: its shape, color and name are fixed. */
  builtin: boolean;
  mainNodeId: string;
  /** Where its new tasks open. Changing it moves no existing task (G10). */
  defaultWorkspaceId: string;
  runtime: BotRuntimeProfile;
  permissionTier: BotPermissionTier;
  memoryMode: BotMemoryMode;
  memory: string;
  /** Bots whose ledgers this Bot does not read (D17: every other Bot is readable unless listed). */
  readExclusions: string[];
  position: number;
  revision: number;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
}

/**
 * What a Bot list row's second line is about. pending: one of its tasks waits
 * on the user, shown first, in the waiting tone. failed: one of its tasks
 * failed, in the error tone. reply: the latest text in its main chat.
 */
export type BotPreviewKind = 'pending' | 'failed' | 'reply';

export interface BotPreview {
  kind: BotPreviewKind;
  /**
   * pending: "{what it asks} · {task title}". failed: "{task title} · {why}".
   * reply: the last assistant text in the main chat, or the user's last
   * message while there is none. Never prefixed: where `by` is 'user' the
   * interface adds its own "You: ".
   */
  text: string;
  /** pending: since when it waits. failed: when it failed. reply: when the message was written. */
  at: number;
  by: 'bot' | 'user';
}

/** A Bot list row (D1): the Bot plus what the left column shows. */
export interface BotListItem extends BotDto {
  /** The row's second line; null while there is nothing to say (the row shows the role). */
  preview: BotPreview | null;
  /** The row's time: the newest of its main chat's last message and its tasks' last change, or its creation before either. */
  lastActivityAt: number;
  /** Its own tasks waiting on the user (D14 Waiting on you), not tasks of other Bots it handed to. */
  pendingCount: number;
  /** Any of its tasks or its main chat running now. */
  running: boolean;
  /** The main chat has a report the user has not opened. */
  unread: boolean;
}

export interface BotCreateInput {
  name: string;
  role: string;
  shape: Exclude<BotShape, 'michi'>;
  color: BotColor;
  runtime: BotRuntimeProfile;
  permissionTier: BotPermissionTier;
  memoryMode: BotMemoryMode;
  defaultWorkspaceId: string;
  readExclusions: string[];
  /** Its own memory's text, ≤ BOT_LIMITS.memory code points; empty when left out. */
  memory?: string;
}

export interface BotUpdateInput extends Partial<BotCreateInput> {
  expectRevision: number;
}

// ---------------------------------------------------------------- tasks

/** A task's identity: its row in the workspace's task database (D14). */
export interface BotTaskRef {
  workspaceId: string;
  databaseId: string;
  rowId: string;
}

export const botTaskKey = (ref: BotTaskRef): string => `${ref.workspaceId}/${ref.databaseId}/${ref.rowId}`;

/**
 * Where a task's work stands. asking_bot: a worker question or approval waits
 * for the owning Bot's judgment (D16), not yet for the user. idle: a task
 * session the user opened that has not started work.
 */
export const BOT_TASK_STATES = ['idle', 'running', 'asking_bot', 'waiting_user', 'done', 'failed', 'stopped'] as const;
export type BotTaskState = (typeof BOT_TASK_STATES)[number];

/** D14: the task database status each state shows as. */
export function taskStatusForBotState(state: BotTaskState): 'todo' | 'doing' | 'waiting' | 'done' {
  switch (state) {
    case 'running':
    case 'asking_bot': return 'doing';
    case 'waiting_user':
    case 'failed': return 'waiting';
    case 'done': return 'done';
    case 'idle':
    case 'stopped': return 'todo';
  }
}

export const isBotTaskOpen = (state: BotTaskState): boolean =>
  state === 'running' || state === 'asking_bot' || state === 'waiting_user';

/** Who started the task: its Bot from main chat, the user, another Bot by handoff, or a routine. */
export const BOT_TASK_ORIGINS = ['bot', 'user', 'handoff', 'routine'] as const;
export type BotTaskOrigin = (typeof BOT_TASK_ORIGINS)[number];

/** Where a handoff's result goes back to (D4): a conversation, and the requesting task when there is one. */
export interface BotReplyTo {
  botId: string;
  nodeId: string;
  task: BotTaskRef | null;
}

/** Steps (D18): a milestone is running, waiting on a card, or done. A failed or stopped task leaves its last step as it was. */
export const BOT_STEP_STATUSES = ['running', 'waiting', 'done'] as const;
export type BotStepStatus = (typeof BOT_STEP_STATUSES)[number];

export interface BotStep {
  id: string;
  /** Order within the task; larger is newer. */
  seq: number;
  /** "What it is doing", ≤ stepText code points. */
  text: string;
  /** The conclusion, ≤ stepResult code points; null until done. */
  result: string | null;
  status: BotStepStatus;
  /** The card a waiting step waits on; it stays set after the answer, for the record. */
  requestId: string | null;
  /** Who closed it: the task's Bot, the user's card answer, or the system (a new step, mark_done, a handoff result). */
  closedBy: 'bot' | 'user' | 'system' | null;
  createdAt: number;
  updatedAt: number;
}

/** D18d: the current step is the newest running step; none when nothing runs. */
export function selectCurrentStep(steps: readonly BotStep[]): BotStep | null {
  let best: BotStep | null = null;
  for (const step of steps) if (step.status === 'running' && (!best || step.seq > best.seq)) best = step;
  return best;
}

/** D18a: newest first. */
export function stepsNewestFirst(steps: readonly BotStep[]): BotStep[] {
  return [...steps].sort((a, b) => b.seq - a.seq);
}

/** The pending card of a task, as rows and receipts name it. The card itself renders in the task session (D10). */
export interface BotTaskRequest {
  id: string;
  kind: 'choice' | 'approval';
  /** One short line: "要你选方案 A / B", "npm test 要你批准". */
  short: string;
  since: number;
  /** D16: the one task card keeps the exact action and the Bot's judgment. */
  approval?: {
    command: string;
    cwd: string | null;
    recommendation?: 'recommend_allow' | 'recommend_deny';
    reason?: string;
  };
}

/**
 * The message a task was dispatched from: the reply whose open_task or
 * handoff call opened it, in the dispatching Bot's conversation. The task's
 * source line opens that conversation at this message.
 */
export interface BotTaskParentMessage {
  nodeId: string;
  messageId: string;
}

export interface BotTaskDto {
  ref: BotTaskRef;
  /** The row's revision (edit_database's expectRev). */
  rev: number;
  botId: string;
  sessionNodeId: string;
  title: string;
  goal: string;
  state: BotTaskState;
  status: 'todo' | 'doing' | 'waiting' | 'done' | string;
  origin: BotTaskOrigin;
  /** handoff: the Bot that asked; null otherwise. */
  requesterBotId: string | null;
  replyTo: BotReplyTo | null;
  /** Null for a task no reply dispatched (the user's, a routine's) and for tasks opened before this was recorded. */
  parentMessage: BotTaskParentMessage | null;
  steps: BotStep[];
  request: BotTaskRequest | null;
  /** mark_done's result: the task's one ending text (probe conclusion). */
  result: string | null;
  /** failed: why, in one line. */
  error: string | null;
  /** All the task's conversations: its session first, then its branches. */
  conversationIds: string[];
  startedAt: number;
  /** When it last became done, failed or stopped; null while open. */
  endedAt: number | null;
  updatedAt: number;
}

/** A task as a row, a receipt or a board card shows it (D18d). */
export function botTaskLine(task: Pick<BotTaskDto, 'state' | 'steps' | 'request' | 'result' | 'error'>): string {
  if (task.state === 'waiting_user' && task.request) return task.request.short;
  if (task.state === 'failed') return task.error ?? '';
  if (task.state === 'done') return task.result ?? '';
  return selectCurrentStep(task.steps)?.text ?? '';
}

/**
 * The Tasks panel (D14/D15): waiting on you oldest first, then running and
 * asking newest change first, then Done of the last seven days newest first.
 * failed shows under Waiting on you; stopped and idle under To do.
 */
export interface BotTaskGroups {
  waiting: BotTaskDto[];
  running: BotTaskDto[];
  todo: BotTaskDto[];
  done: BotTaskDto[];
  /** Done older than the window: the panel shows only their count (they stay in Pages and ⌘K). */
  olderDoneCount: number;
}

export function groupBotTasks(tasks: readonly BotTaskDto[], now: number): BotTaskGroups {
  const groups: BotTaskGroups = { waiting: [], running: [], todo: [], done: [], olderDoneCount: 0 };
  for (const task of tasks) {
    switch (taskStatusForBotState(task.state)) {
      case 'waiting': groups.waiting.push(task); break;
      case 'doing': groups.running.push(task); break;
      case 'todo': groups.todo.push(task); break;
      case 'done':
        if (task.endedAt !== null && now - task.endedAt <= BOT_LIMITS.doneWindowMs) groups.done.push(task);
        else groups.olderDoneCount += 1;
        break;
    }
  }
  const waitedSince = (t: BotTaskDto) => t.request?.since ?? t.endedAt ?? t.updatedAt;
  groups.waiting.sort((a, b) => waitedSince(a) - waitedSince(b));
  groups.running.sort((a, b) => b.updatedAt - a.updatedAt);
  groups.todo.sort((a, b) => b.updatedAt - a.updatedAt);
  groups.done.sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
  return groups;
}

// ---------------------------------------------------------------- nodes

/** What a conversation is to its Bot: the main chat, a task session, or a branch under either. */
export type BotNodeRole = 'main' | 'task' | 'branch';

export interface BotNodeBindingDto {
  botId: string;
  role: BotNodeRole;
  /** The task the node belongs to: a task session's own, a branch's task; null for the main chat and its branches. */
  task: BotTaskRef | null;
}

// ---------------------------------------------------------------- ledger

/**
 * Ledger line kinds (D3). Lines that wake the Bot's main chat: done, failed,
 * and needs_bot (a worker question or approval the Bot judges first, D16).
 * needs_you is written when a card goes to the user; the Bot already knows,
 * so it does not wake. User messages, answers and approvals only append.
 */
export const BOT_LEDGER_KINDS = [
  'opened',
  'user_said',
  'chose',
  'approved',
  'denied',
  'needs_bot',
  'needs_you',
  'done',
  'failed',
  'stopped',
  'marked_done',
  'handed_out',
  'handed_in',
  'handoff_result',
] as const;
export type BotLedgerKind = (typeof BOT_LEDGER_KINDS)[number];

export const BOT_LEDGER_WAKE_KINDS: ReadonlySet<BotLedgerKind> = new Set<BotLedgerKind>(['done', 'failed', 'needs_bot']);

/** The glyph the ledger inspector shows for a kind. user_said is a word, not a glyph: Michi's interface is English (owner 2026-12-18). */
export const BOT_LEDGER_GLYPH: Record<BotLedgerKind, string> = {
  opened: '+', user_said: 'You', chose: '✓', approved: '✓', denied: '■', needs_bot: '?', needs_you: '●',
  done: '✓', failed: '✕', stopped: '■', marked_done: '✓', handed_out: '→', handed_in: '←', handoff_result: '←',
};

export interface BotLedgerLine {
  seq: number;
  /** "L<seq>": what a status answer cites. */
  id: string;
  botId: string;
  workspaceId: string;
  kind: BotLedgerKind;
  /** ≤ ledgerLine code points. */
  text: string;
  nodeId: string | null;
  task: BotTaskRef | null;
  messageId: string | null;
  requestId: string | null;
  at: number;
}

export const ledgerLineId = (seq: number): string => `L${seq}`;

export interface BotLedgerPage {
  lines: BotLedgerLine[];
  /** The reading Bot's cursor in this ledger: lines at or below it have reached a turn. */
  cursorSeq: number;
  /** Pass as `before` for older lines; null at the start. */
  nextBefore: number | null;
}

// ---------------------------------------------------------------- tools

/**
 * Bot tool names on the michi_internal server. list_tasks and ask_user are the
 * existing tools: on a Bot node the server scopes list_tasks to the Bot and
 * binds ask_user to the task's current step.
 */
export const BOT_TOOL = {
  openTask: 'open_task',
  say: 'say_to_task',
  stepStart: 'step_start',
  stepFinish: 'step_finish',
  markDone: 'mark_done',
  readLedger: 'read_ledger',
  askBot: 'ask_bot',
  handoff: 'handoff',
  createRoutine: 'create_routine',
  answerWorker: 'answer_worker',
  escalateToUser: 'escalate_to_user',
  judgeApproval: 'judge_approval',
} as const;
export type BotToolName = (typeof BOT_TOOL)[keyof typeof BOT_TOOL];

/** Probe-verified layers: the main chat directs work and never does it; a task session works and never directs. */
export const BOT_MAIN_TOOLS: readonly string[] = [
  BOT_TOOL.openTask, 'list_tasks', BOT_TOOL.say, BOT_TOOL.readLedger, BOT_TOOL.askBot, BOT_TOOL.handoff,
  BOT_TOOL.createRoutine, BOT_TOOL.answerWorker, BOT_TOOL.escalateToUser, BOT_TOOL.judgeApproval,
];
export const BOT_TASK_TOOLS: readonly string[] = [
  'list_tasks', BOT_TOOL.stepStart, BOT_TOOL.stepFinish, 'ask_user', BOT_TOOL.markDone, BOT_TOOL.readLedger,
  BOT_TOOL.askBot, BOT_TOOL.handoff,
];

export const BOT_APPROVAL_VERDICTS = ['block', 'recommend_allow', 'recommend_deny', 'approve'] as const;
export type BotApprovalVerdict = (typeof BOT_APPROVAL_VERDICTS)[number];

// ---------------------------------------------------------------- receipts

/** Tool calls the main chat shows as a task receipt (D18d): the call's output carries the task. */
export const BOT_RECEIPT_TOOLS: ReadonlySet<string> = new Set([BOT_TOOL.openTask, BOT_TOOL.handoff, BOT_TOOL.say]);

/** The JSON a receipt tool returns; the frontend renders the receipt from it and the live task. */
export interface BotReceiptOutput {
  task: BotTaskRef;
  botId: string;
  sessionNodeId: string;
  title: string;
}

export function parseBotReceiptOutput(value: unknown): BotReceiptOutput | null {
  let v = value;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return null; } }
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const t = o.task as Record<string, unknown> | undefined;
  if (!t || typeof t.workspaceId !== 'string' || typeof t.databaseId !== 'string' || typeof t.rowId !== 'string') return null;
  if (typeof o.botId !== 'string' || typeof o.sessionNodeId !== 'string' || typeof o.title !== 'string') return null;
  return { task: { workspaceId: t.workspaceId, databaseId: t.databaseId, rowId: t.rowId }, botId: o.botId, sessionNodeId: o.sessionNodeId, title: o.title };
}

// ---------------------------------------------------------------- events

/**
 * Background feed event (POST /chats/background/subscribe) after a Bot, one
 * of its tasks, Steps or ledger changed. An invalidation only: open views
 * refetch what it names.
 */
export const BOTS_CHANGED_EVENT = 'bots_changed';

export interface BotsChangedEvent {
  change: 'bot' | 'task' | 'ledger';
  botId: string;
  workspaceId: string;
  /** change 'task': the row. */
  rowId?: string;
  at: number;
}

export function isBotsChangedEvent(value: unknown): value is BotsChangedEvent {
  if (!value || typeof value !== 'object') return false;
  const e = value as Record<string, unknown>;
  return (e.change === 'bot' || e.change === 'task' || e.change === 'ledger')
    && typeof e.botId === 'string' && typeof e.workspaceId === 'string'
    && (e.rowId === undefined || typeof e.rowId === 'string');
}

// ---------------------------------------------------------------- HTTP

/** Routes under /api (backend/src/routes/bots.ts). Bodies and replies are the types above. */
export const BOT_ROUTES = {
  list: '/bots',                                   // GET → { bots: BotListItem[] }; POST BotCreateInput → { bot: BotDto }
  one: '/bots/:botId',                             // PATCH BotUpdateInput → { bot: BotDto }
  archive: '/bots/:botId/archive',                 // POST → { bot: BotDto }
  tasks: '/bots/:botId/tasks',                     // GET → BotTasksResponse
  task: '/bots/:botId/tasks/:rowId',               // GET ?workspaceId&databaseId → { task: BotTaskDto }
  markDone: '/bots/:botId/tasks/:rowId/done',      // POST { workspaceId, databaseId, expectRev } → { task }
  stop: '/bots/:botId/tasks/:rowId/stop',          // POST { workspaceId, databaseId } → { task }
  ledger: '/bots/:botId/ledger',                   // GET ?before&limit → BotLedgerPage
  nodeBinding: '/bot-nodes/:nodeId',               // GET → { binding: BotNodeBindingDto | null }
} as const;

export interface BotTasksResponse {
  /** The Bot's own tasks. */
  tasks: BotTaskDto[];
  /** Tasks it handed to other Bots that are still open, or ended in the Done window: shown as links under it (D6). */
  outgoing: BotTaskDto[];
}
