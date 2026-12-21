/**
 * Bots: the backend service contract the lanes build against
 * (.contexts/grokbot-impl/plan.md). Each interface has one owner module:
 *   BotRegistry, BotNodeResolver  → registry.ts   (lane B1)
 *   BotTaskService                → tasks.ts      (lane B2)
 *   BotStepService                → steps.ts      (lane B2)
 *   BotLedgerService              → ledger.ts     (lane B2)
 * Callers (routes, runtime tools, wakes) import the singletons from those
 * modules, or take a BotServices object so tests can pass fakes.
 *
 * Identity is never an argument a model supplies: a BotCaller comes from the
 * calling session's binding (BotNodeResolver), and every method checks the
 * owner, the workspace and the Bot it acts on.
 */
import type {
  BotCreateInput,
  BotDto,
  BotLedgerKind,
  BotLedgerLine,
  BotLedgerPage,
  BotListItem,
  BotNodeBindingDto,
  BotReplyTo,
  BotStep,
  BotTaskDto,
  BotTaskOrigin,
  BotTaskRef,
  BotTaskRequest,
  BotTaskState,
  BotTasksResponse,
  BotUpdateInput,
} from 'michi-shared';

export type BotErrorCode = 'not_found' | 'forbidden' | 'conflict' | 'invalid' | 'layer' | 'unavailable';

/** HTTP: not_found 404, forbidden 403, conflict 409, invalid/layer 400, unavailable 503. Tools return the message. */
export class BotError extends Error {
  constructor(readonly code: BotErrorCode, message: string) {
    super(message);
    this.name = 'BotError';
  }
}

/** A session acting as its Bot: resolved from the node, never from tool arguments. */
export interface BotCaller extends BotNodeBindingDto {
  ownerUserId: string;
  workspaceId: string;
  nodeId: string;
  turnId: string | null;
  carriedReadExclusions?: readonly string[];
}

export interface BotNodeResolver {
  /** The Bot binding of a conversation, owner-checked (null owner = local). */
  bindingForNode(nodeId: string, ownerUserId: string): BotCaller | null;
}

export interface BotRegistry {
  list(ownerUserId: string): BotListItem[];
  get(ownerUserId: string, botId: string): BotDto | null;
  /** Live Bot by name, case-insensitively. */
  findByName(ownerUserId: string, name: string): BotDto | null;
  /** Mints the Bot and its main chat (a root chat in its default workspace) together. */
  create(ownerUserId: string, input: BotCreateInput): Promise<BotDto>;
  /** expectRevision must match (conflict otherwise). Runtime/model/tier changes apply to new turns and new tasks. */
  update(ownerUserId: string, botId: string, input: BotUpdateInput): BotDto;
  archive(ownerUserId: string, botId: string): BotDto;
  /** The built-in Michi Bot, created on first use. */
  ensureBuiltin(ownerUserId: string, defaultWorkspaceId: string): Promise<BotDto>;
}

export interface OpenTaskInput {
  /** The Bot that owns the new task (the caller's, or a handoff's target). */
  botId: string;
  title: string;
  goal: string;
  origin: BotTaskOrigin;
  requesterBotId?: string | null;
  replyTo?: BotReplyTo | null;
  /**
   * The turn whose reply dispatched the task, from the calling session's
   * binding. The service records that reply as the task's parentMessage when
   * the conversation is a live one of the dispatching Bot, and nothing otherwise.
   */
  dispatchedFrom?: { nodeId: string; turnId: string } | null;
  /** Idempotency: the same id returns the task it opened. */
  operationId: string;
}

export interface BotTaskTransition {
  state: BotTaskState;
  request?: BotTaskRequest | null;
  error?: string | null;
  by: 'bot' | 'user' | 'system';
}

export interface BotTaskService {
  /** One transaction: row in the workspace's task database (Bot and Status cells), task session node, bot_tasks row, ledger 'opened'. */
  openTask(ownerUserId: string, input: OpenTaskInput): Promise<BotTaskDto>;
  get(ownerUserId: string, ref: BotTaskRef): BotTaskDto | null;
  getBySessionNode(ownerUserId: string, nodeId: string): BotTaskDto | null;
  /** The Tasks panel: its own tasks and its outgoing handoffs. */
  listForBot(ownerUserId: string, botId: string): BotTasksResponse;
  /** Open tasks for the turn header, newest change first. */
  openTasks(ownerUserId: string, botId: string, limit: number): BotTaskDto[];
  /** Moves a task's state and projects its Status cell (D14); appends the matching ledger line. */
  transition(ownerUserId: string, ref: BotTaskRef, next: BotTaskTransition): BotTaskDto;
  /** mark_done (by 'bot', needs a finished step) or the user's ✓ (by 'user'). Closes running steps; result is the task's one ending text. */
  markDone(ownerUserId: string, ref: BotTaskRef, input: { result: string | null; by: 'bot' | 'user'; expectRev?: number }): BotTaskDto;
  stop(ownerUserId: string, ref: BotTaskRef): BotTaskDto;
}

export interface BotStepService {
  list(ownerUserId: string, ref: BotTaskRef): BotStep[];
  /** ≤ stepText; closes the running step (closedBy 'system'). Refused while a step waits on a card. */
  start(ownerUserId: string, ref: BotTaskRef, input: { text: string; sourceKey: string }): BotStep;
  /** ≤ stepResult; finishes the running step. */
  finish(ownerUserId: string, ref: BotTaskRef, input: { result: string; sourceKey: string }): BotStep;
  /** ask_user: the running step waits on requestId. */
  waitOn(ownerUserId: string, ref: BotTaskRef, requestId: string): BotStep | null;
  /** The card's answer closes exactly the step waiting on requestId ("你选了 X"). Stale ids change nothing. */
  answer(ownerUserId: string, ref: BotTaskRef, requestId: string, conclusion: string, by: 'user' | 'bot'): BotStep | null;
  /** A handoff's result lands in the requesting task as a done step. */
  recordHandoffResult(ownerUserId: string, ref: BotTaskRef, input: { text: string; result: string; sourceKey: string }): BotStep;
}

export interface AppendLedgerInput {
  botId: string;
  workspaceId: string;
  kind: BotLedgerKind;
  /** Clipped to ledgerLine code points. */
  text: string;
  /** The durable source's identity: one line per event. */
  eventKey: string;
  nodeId?: string | null;
  task?: BotTaskRef | null;
  messageId?: string | null;
  requestId?: string | null;
}

export interface LedgerDelta {
  lines: BotLedgerLine[];
  /** Advance the cursor to this after the turn carrying the lines is delivered. */
  throughSeq: number;
  hasMore: boolean;
}

export interface BotLedgerService {
  /** Null when the event key was already written. Calls every onLine hook in the same transaction. */
  append(ownerUserId: string, input: AppendLedgerInput): BotLedgerLine | null;
  /** Lines after the reader's cursor, oldest first, at most limit. */
  delta(ownerUserId: string, readerBotId: string, sourceBotId: string, limit: number): LedgerDelta;
  /** Monotonic: never moves a cursor back. */
  advance(ownerUserId: string, readerBotId: string, sourceBotId: string, throughSeq: number): void;
  /** Newest first. Throws forbidden when the reader may not read the source. */
  page(ownerUserId: string, readerBotId: string, sourceBotId: string, input: { before?: number | null; limit?: number; carriedExclusions?: readonly string[] }): BotLedgerPage;
  /** Own ledger, or another live Bot of the owner; a carried exclusion can deny either (D17). */
  canRead(ownerUserId: string, readerBotId: string, sourceBotId: string, carriedExclusions?: readonly string[]): boolean;
  /** Wakes (lane W) register here; hooks run inside the append transaction. */
  onLine(hook: (ownerUserId: string, line: BotLedgerLine) => void): () => void;
}

export interface BotServices {
  registry: BotRegistry;
  nodes: BotNodeResolver;
  tasks: BotTaskService;
  steps: BotStepService;
  ledger: BotLedgerService;
}

/** Why a Bot's main chat is woken. Lane W delivers these through the wakes outbox. */
export type BotWakeReason = 'ledger' | 'approval' | 'ask_bot' | 'handoff_result';

export interface BotWakeInput {
  /** Idempotency: one key owes one wake, however often it is enqueued. */
  key: string;
  reason: BotWakeReason;
  task?: BotTaskRef | null;
  requestId?: string | null;
  /** Ledger identity and immutable completion data; never step transcripts. */
  ledgerSeq?: number;
  kind?: BotLedgerKind;
  text?: string;
  nextAction?: string | null;
  /** Handoff results may return to a task instead of the main chat. */
  targetNodeId?: string;
  carriedReadExclusions?: readonly string[];
}

export interface BotWakeService {
  /** Owe one wake of the Bot's main chat, inside the transaction that made the reason true. */
  owe(ownerUserId: string, botId: string, input: BotWakeInput): void;
}

/** For test fakes: a service whose every call throws 'unavailable'. */
export function unimplemented<T extends object>(name: string): T {
  return new Proxy({} as T, {
    get(_target, prop) {
      if (prop === 'then') return undefined;
      return () => { throw new BotError('unavailable', `${name}.${String(prop)} is not implemented yet`); };
    },
  });
}
