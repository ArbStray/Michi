import { useEffect, useSyncExternalStore } from 'react';
import {
  botTaskKey,
  type BotCreateInput,
  type BotDto,
  type BotLedgerLine,
  type BotListItem,
  type BotTaskDto,
  type BotTaskRef,
  type BotUpdateInput,
  type BotsChangedEvent,
} from 'michi-shared';
import {
  archiveBot, createBot, fetchBotLedger, fetchBotTask, fetchBotTasks, fetchBots, markBotTaskDone, stopBotTask, updateBot,
} from '../../services/api/bots';
import { HttpResponseError } from '../../services/api/httpError';
import { subscribeBotsChanged } from './botsChangedFeed';

/**
 * What Bot mode shows of the backend's Bots: the Bot list, each Bot's tasks
 * (its own and the ones it handed out) and its ledger pages. One store per
 * window; the background feed's `bots_changed` frames (botsChangedFeed.ts)
 * refetch what they name, and only what is loaded.
 *
 * Every request takes a number when it starts, and a reply lands only when no
 * newer request has landed for the same thing: a slow list read never puts
 * back a task that a later read, Stop or Mark done changed.
 */

export type BotLoadStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface BotsEntry {
  status: BotLoadStatus;
  /** Live Bots; archived ones are left out. */
  bots: BotListItem[];
}

export interface BotTasksEntry {
  status: BotLoadStatus;
  tasks: BotTaskDto[];
  outgoing: BotTaskDto[];
}

export interface BotLedgerEntry {
  status: BotLoadStatus;
  lines: BotLedgerLine[];
  cursorSeq: number;
  nextBefore: number | null;
  loadingOlder: boolean;
}

export interface BotStoreState {
  bots: BotsEntry;
  tasks: Readonly<Record<string, BotTasksEntry>>;
  ledgers: Readonly<Record<string, BotLedgerEntry>>;
}

const EMPTY_TASKS: BotTasksEntry = { status: 'idle', tasks: [], outgoing: [] };
const EMPTY_LEDGER: BotLedgerEntry = { status: 'idle', lines: [], cursorSeq: 0, nextBefore: null, loadingOlder: false };
const INITIAL: BotStoreState = { bots: { status: 'idle', bots: [] }, tasks: {}, ledgers: {} };

let state: BotStoreState = INITIAL;
const listeners = new Set<() => void>();

function set(next: BotStoreState): void {
  if (next === state) return;
  state = next;
  for (const listener of [...listeners]) listener();
}

export const getBotStore = (): BotStoreState => state;

export function subscribeBotStore(listener: () => void): () => void {
  listeners.add(listener);
  ensureFeed();
  return () => { listeners.delete(listener); };
}

// ---------------------------------------------------------------- ordering

let requestSeq = 0;
const nextSeq = () => ++requestSeq;
/** The newest request that landed: the Bot list, one Bot, one Bot's task list, one task, one ledger's head. */
let botsLanded = 0;
const botLanded = new Map<string, number>();
const tasksLanded = new Map<string, number>();
const taskLanded = new Map<string, number>();
const ledgerLanded = new Map<string, number>();
/** Ledgers whose older pages were read: their `nextBefore` is theirs, not the head's. */
const ledgerPaged = new Set<string>();

const live = (bots: readonly BotListItem[]) => bots.filter((bot) => bot.archivedAt === null);

// ---------------------------------------------------------------- Bots

const dtoFields = (bot: BotDto): BotDto => {
  const { preview: _p, lastActivityAt: _a, pendingCount: _c, running: _r, unread: _u, ...dto } = bot as BotListItem;
  return dto;
};

export function loadBots(): Promise<void> {
  const seq = nextSeq();
  if (state.bots.status !== 'ready') set({ ...state, bots: { ...state.bots, status: 'loading' } });
  return fetchBots().then((bots) => {
    if (seq < botsLanded) return;
    botsLanded = seq;
    const current = new Map(state.bots.bots.map((bot) => [bot.id, bot]));
    const merged = bots.map((bot) => {
      const kept = current.get(bot.id);
      // A Save or create that landed after this read started keeps its fields.
      if (kept && (botLanded.get(bot.id) ?? 0) > seq) return { ...bot, ...dtoFields(kept) };
      botLanded.set(bot.id, seq);
      return bot;
    });
    // A Bot created after this read started is not in it yet.
    const listed = new Set(bots.map((bot) => bot.id));
    const newer = state.bots.bots.filter((bot) => !listed.has(bot.id) && (botLanded.get(bot.id) ?? 0) > seq);
    set({ ...state, bots: { status: 'ready', bots: live([...merged, ...newer]) } });
  }, () => {
    if (seq < botsLanded) return;
    set({ ...state, bots: { ...state.bots, status: 'error' } });
  });
}

/**
 * Bot mode's lists, read before its first visit (TerminalShell, while
 * Settings › Experimental › Bots is on): the Bot list, then each Bot's Tasks
 * not read yet. The feed keeps them current from here on, as it does what
 * Bot mode reads itself.
 */
export async function readBotsAhead(): Promise<void> {
  ensureFeed();
  if (state.bots.status === 'idle') await loadBots();
  for (const bot of state.bots.bots) if (!state.tasks[bot.id]) void loadBotTasks(bot.id);
}

/** A Bot the server returned (create, Save, archive), landed at `seq`. */
function applyBot(bot: BotDto, seq: number): void {
  if ((botLanded.get(bot.id) ?? 0) > seq) return;
  botLanded.set(bot.id, seq);
  const bots = state.bots.bots;
  const at = bots.findIndex((item) => item.id === bot.id);
  const item: BotListItem = at >= 0 ? { ...bots[at], ...dtoFields(bot) } : { ...bot, preview: null, lastActivityAt: bot.createdAt, pendingCount: 0, running: false, unread: false };
  const next = at >= 0 ? bots.map((entry, index) => (index === at ? item : entry)) : [...bots, item];
  set({ ...state, bots: { ...state.bots, bots: live(next) } });
}

export async function createBotAction(input: BotCreateInput): Promise<BotDto> {
  const seq = nextSeq();
  const bot = await createBot(input);
  applyBot(bot, seq);
  void loadBots();
  return bot;
}

export async function updateBotAction(botId: string, input: BotUpdateInput): Promise<BotDto> {
  const seq = nextSeq();
  const bot = await updateBot(botId, input);
  applyBot(bot, seq);
  return bot;
}

export async function archiveBotAction(botId: string): Promise<void> {
  const seq = nextSeq();
  applyBot(await archiveBot(botId), seq);
}

// ---------------------------------------------------------------- tasks

const tasksOf = (botId: string): BotTasksEntry => state.tasks[botId] ?? EMPTY_TASKS;

function setTasks(botId: string, entry: BotTasksEntry): void {
  set({ ...state, tasks: { ...state.tasks, [botId]: entry } });
}

export function loadBotTasks(botId: string): Promise<void> {
  const seq = nextSeq();
  const before = tasksOf(botId);
  if (before.status !== 'ready') setTasks(botId, { ...before, status: 'loading' });
  return fetchBotTasks(botId).then(({ tasks, outgoing }) => {
    if (seq < (tasksLanded.get(botId) ?? 0)) return;
    tasksLanded.set(botId, seq);
    const cached = new Map([...tasksOf(botId).tasks, ...tasksOf(botId).outgoing].map((task) => [botTaskKey(task.ref), task]));
    const fresh = (task: BotTaskDto) => {
      const key = botTaskKey(task.ref);
      const kept = cached.get(key);
      if (kept && (taskLanded.get(key) ?? 0) > seq) return kept;
      taskLanded.set(key, Math.max(taskLanded.get(key) ?? 0, seq));
      return task;
    };
    setTasks(botId, { status: 'ready', tasks: tasks.map(fresh), outgoing: outgoing.map(fresh) });
  }, () => {
    if (seq < (tasksLanded.get(botId) ?? 0)) return;
    setTasks(botId, { ...tasksOf(botId), status: 'error' });
  });
}

/** One task as the server now has it, landed at `seq`, in every list that shows it. */
function applyTask(task: BotTaskDto, seq: number): void {
  const key = botTaskKey(task.ref);
  if ((taskLanded.get(key) ?? 0) > seq) return;
  taskLanded.set(key, seq);
  let changed = false;
  const tasks: Record<string, BotTasksEntry> = {};
  for (const [botId, entry] of Object.entries(state.tasks)) {
    const swap = (list: BotTaskDto[]) => {
      const at = list.findIndex((item) => botTaskKey(item.ref) === key);
      if (at < 0) return list;
      changed = true;
      return list.map((item, index) => (index === at ? task : item));
    };
    tasks[botId] = { ...entry, tasks: swap(entry.tasks), outgoing: swap(entry.outgoing) };
  }
  if (changed) set({ ...state, tasks });
}

/** Every loaded task, its own Bot's list first. */
export function allLoadedTasks(store: BotStoreState = state): BotTaskDto[] {
  const own = Object.values(store.tasks).flatMap((entry) => entry.tasks);
  const outgoing = Object.values(store.tasks).flatMap((entry) => entry.outgoing);
  const seen = new Set<string>();
  return [...own, ...outgoing].filter((task) => {
    const key = botTaskKey(task.ref);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function findBotTask(store: BotStoreState, ref: BotTaskRef): BotTaskDto | null {
  const key = botTaskKey(ref);
  return allLoadedTasks(store).find((task) => botTaskKey(task.ref) === key) ?? null;
}

/** ✓ Mark Done on the row revision shown (G02: the server stops the running work and withdraws the card first). */
export async function markBotTaskDoneAction(task: BotTaskDto): Promise<void> {
  const seq = nextSeq();
  applyTask(await markBotTaskDone(task.botId, task.ref, task.rev), seq);
}

export async function stopBotTaskAction(task: BotTaskDto): Promise<void> {
  const seq = nextSeq();
  applyTask(await stopBotTask(task.botId, task.ref), seq);
}

const refreshTaskLists = () => { for (const botId of Object.keys(state.tasks)) void loadBotTasks(botId); };

function refreshTask(task: BotTaskDto): void {
  const seq = nextSeq();
  fetchBotTask(task.botId, task.ref).then((fresh) => applyTask(fresh, seq), (error: unknown) => {
    // Gone from its Bot (moved or removed): the lists say where it is now.
    if (error instanceof HttpResponseError && error.status === 404) refreshTaskLists();
  });
}

// ---------------------------------------------------------------- ledger

const ledgerOf = (botId: string): BotLedgerEntry => state.ledgers[botId] ?? EMPTY_LEDGER;

function setLedger(botId: string, entry: BotLedgerEntry): void {
  set({ ...state, ledgers: { ...state.ledgers, [botId]: entry } });
}

const mergeLines = (a: readonly BotLedgerLine[], b: readonly BotLedgerLine[]) =>
  [...new Map([...a, ...b].map((line) => [line.seq, line])).values()].sort((x, y) => y.seq - x.seq);

/** The newest page; older pages already read stay. */
export function loadBotLedger(botId: string): Promise<void> {
  const seq = nextSeq();
  const before = ledgerOf(botId);
  if (before.status !== 'ready') setLedger(botId, { ...before, status: 'loading' });
  return fetchBotLedger(botId).then((page) => {
    if (seq < (ledgerLanded.get(botId) ?? 0)) return;
    ledgerLanded.set(botId, seq);
    const current = ledgerOf(botId);
    setLedger(botId, {
      ...current,
      status: 'ready',
      lines: mergeLines(current.lines, page.lines),
      cursorSeq: page.cursorSeq,
      nextBefore: ledgerPaged.has(botId) ? current.nextBefore : page.nextBefore,
    });
  }, () => {
    if (seq < (ledgerLanded.get(botId) ?? 0)) return;
    setLedger(botId, { ...ledgerOf(botId), status: 'error' });
  });
}

export function loadOlderBotLedger(botId: string, before: number): Promise<void> {
  const entry = ledgerOf(botId);
  if (entry.loadingOlder) return Promise.resolve();
  setLedger(botId, { ...entry, loadingOlder: true });
  return fetchBotLedger(botId, { before }).then((page) => {
    const current = ledgerOf(botId);
    ledgerPaged.add(botId);
    setLedger(botId, { ...current, loadingOlder: false, lines: mergeLines(current.lines, page.lines), nextBefore: page.nextBefore });
  }, () => {
    setLedger(botId, { ...ledgerOf(botId), loadingOlder: false, status: 'error' });
  });
}

// ---------------------------------------------------------------- feed

const REFRESH_DELAY_MS = 40;
let pending: { bots: boolean; tasks: Map<string, BotTaskDto>; ledgers: Set<string>; allLists: boolean } | null = null;

function schedule(): NonNullable<typeof pending> {
  if (!pending) {
    pending = { bots: false, tasks: new Map(), ledgers: new Set(), allLists: false };
    setTimeout(flush, REFRESH_DELAY_MS);
  }
  return pending;
}

function flush(): void {
  const work = pending;
  pending = null;
  if (!work) return;
  if (work.bots && state.bots.status !== 'idle') void loadBots();
  if (work.allLists) refreshTaskLists();
  // A known row is read alone, and lands in its Bot's list and in each list that shows it as handed out.
  else for (const task of work.tasks.values()) refreshTask(task);
  for (const botId of work.ledgers) if (state.ledgers[botId]) void loadBotLedger(botId);
}

/** What one `bots_changed` frame refetches: the Bot list for counts and previews, and the Bot, row or ledger it names. */
export function noteBotsChanged(event: BotsChangedEvent): void {
  const work = schedule();
  work.bots = true;
  if (event.change === 'ledger') work.ledgers.add(event.botId);
  if (event.change !== 'task') return;
  const known = event.rowId === undefined ? [] : allLoadedTasks().filter((task) => task.ref.rowId === event.rowId && task.ref.workspaceId === event.workspaceId);
  if (known.length) for (const task of known) work.tasks.set(botTaskKey(task.ref), task);
  // A row no list holds yet: a new task, which its Bot lists and a requester lists as outgoing.
  else work.allLists = true;
}

function noteFeedReopened(): void {
  const work = schedule();
  work.bots = true;
  work.allLists = true;
  for (const botId of Object.keys(state.ledgers)) work.ledgers.add(botId);
}

let feedOff: (() => void) | null = null;
function ensureFeed(): void {
  feedOff ??= subscribeBotsChanged({ changed: noteBotsChanged, reopened: noteFeedReopened });
}

// ---------------------------------------------------------------- hooks

export function useBotStore(): BotStoreState {
  return useSyncExternalStore(subscribeBotStore, getBotStore, getBotStore);
}

/** The Bot list, read once it is first wanted. */
export function useBots(): BotsEntry {
  const store = useBotStore();
  useEffect(() => { if (getBotStore().bots.status === 'idle') void loadBots(); }, []);
  return store.bots;
}

/** One Bot's tasks, read once they are first wanted. */
export function useBotTasks(botId: string | null): BotTasksEntry {
  const store = useBotStore();
  useEffect(() => { if (botId && !getBotStore().tasks[botId]) void loadBotTasks(botId); }, [botId]);
  return (botId && store.tasks[botId]) || EMPTY_TASKS;
}

/** One Bot's ledger, read once it is first wanted. */
export function useBotLedger(botId: string | null): BotLedgerEntry {
  const store = useBotStore();
  useEffect(() => { if (botId && !getBotStore().ledgers[botId]) void loadBotLedger(botId); }, [botId]);
  return (botId && store.ledgers[botId]) || EMPTY_LEDGER;
}

/** @testonly */
export function resetBotStoreForTests(): void {
  state = INITIAL;
  requestSeq = 0;
  botsLanded = 0;
  botLanded.clear();
  tasksLanded.clear();
  taskLanded.clear();
  ledgerLanded.clear();
  ledgerPaged.clear();
  pending = null;
  feedOff?.();
  feedOff = null;
}
