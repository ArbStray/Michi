import { useSyncExternalStore } from 'react';
import { BOT_LIMITS, botTaskKey, type BotTaskRef } from 'michi-shared';

/**
 * Where one window is in Bot mode (owner decisions D6, D8, D13).
 *
 * The host Bot is the one whose main chat anchors the view. Opening a task,
 * even another Bot's, never changes the host: the task shows in the host's
 * right panel, or beside the main chat once promoted. The main chat is never
 * replaced. A branch of a Bot's conversation (of a main chat, a task session
 * or another branch) has the same place: the host's right panel (owner
 * 2026-12-18), never a pane of the Dashboard.
 *
 * One state serves both layouts, so a window that crosses the phone
 * breakpoint keeps its host, its open task and its way back. A desktop reads
 * `panel`, `panes` and `focus`; a phone shows the top of `stack`, and the Bot
 * list while it is empty. The stack also gives the desktop panel its Back: a
 * task opened from Tasks returns to Tasks, a task opened from another task
 * returns to that one, and a branch returns to what it was opened over.
 */

/** What the right panel shows. */
export type BotPanel =
  | { kind: 'tasks' }
  | { kind: 'ledger' }
  | { kind: 'task'; task: BotTaskRef }
  /** A branch, by its conversation. What it hangs under and whose it is are the conversation's own facts. */
  | { kind: 'branch'; nodeId: string };

/** The panel's two lists, as `openPanel` names them. */
export type BotPanelView = 'tasks' | 'ledger';

/** One page above the Bot list on a phone: the host's main chat, or what the panel would show. */
export type BotPage = { kind: 'chat' } | BotPanel;

/** `focus` when the main chat has it; otherwise `focus` is a task's key (botTaskKey) or a branch's (botBranchKey). */
export const BOT_FOCUS_MAIN = 'main';

/** `focus` while a branch in the panel has it. A task's key has no such prefix. */
export const botBranchKey = (nodeId: string): string => `branch:${nodeId}`;

export interface BotRouteState {
  /** Null until a Bot is chosen. */
  hostBotId: string | null;
  /** The conversation in use: BOT_FOCUS_MAIN, the key of a task in a pane or in the panel, or of the branch in the panel. */
  focus: string;
  /** Null: the panel is closed. */
  panel: BotPanel | null;
  /** Tasks promoted beside the main chat, oldest first; at most BOT_LIMITS.extraPanes. */
  panes: BotTaskRef[];
  /** The phone's pages above the Bot list, oldest first. Empty, or starting with the main chat. */
  stack: BotPage[];
}

export type BotRouteAction =
  /** A Bot picked in the list (or its owner link): its main chat, on a fresh stack. */
  | { type: 'selectBot'; botId: string }
  /** A task opened from a receipt, a Tasks row or ⌘K. `ownerBotId` becomes the host only when there is none. */
  | { type: 'openTask'; task: BotTaskRef; ownerBotId?: string }
  /** A branch opened from its row under a reply, ⌘K, a notification or a link. `ownerBotId` as for a task. */
  | { type: 'openBranch'; nodeId: string; ownerBotId?: string }
  /** The panel on Tasks or the ledger; null closes it. */
  | { type: 'openPanel'; panel: BotPanelView | null }
  /** ⤢: the task becomes a pane beside the main chat. */
  | { type: 'promoteTask'; task: BotTaskRef }
  /** Closes a promoted pane. The task itself goes on. */
  | { type: 'closePane'; task: BotTaskRef }
  /** A click or keystroke in a conversation that is on screen. */
  | { type: 'focus'; target: typeof BOT_FOCUS_MAIN | BotTaskRef | { nodeId: string } }
  /** One step back: the phone's Back, and the panel's own Back on a desktop. */
  | { type: 'back' }
  /** No host any more (its Bot is gone). */
  | { type: 'reset' };

export const INITIAL_BOT_ROUTE: BotRouteState = {
  hostBotId: null,
  focus: BOT_FOCUS_MAIN,
  panel: { kind: 'tasks' },
  panes: [],
  stack: [],
};

const TASKS: BotPanel = { kind: 'tasks' };
const CHAT: BotPage = { kind: 'chat' };

/** A page that is one conversation: a task's or a branch's. */
type BotConversationPage = Extract<BotPanel, { kind: 'task' | 'branch' }>;
const isConversation = (page: BotPage | null | undefined): page is BotConversationPage =>
  page?.kind === 'task' || page?.kind === 'branch';
/** A conversation page's `focus`. */
const pageKey = (page: BotConversationPage) => (page.kind === 'task' ? botTaskKey(page.task) : botBranchKey(page.nodeId));

const sameTask = (a: BotTaskRef, b: BotTaskRef) => botTaskKey(a) === botTaskKey(b);
const samePage = (a: BotPage, b: BotPage) =>
  a.kind === b.kind && (!isConversation(a) || (isConversation(b) && pageKey(a) === pageKey(b)));
const inPanes = (panes: readonly BotTaskRef[], task: BotTaskRef) => panes.some((pane) => sameTask(pane, task));
/** A copy with only the identity, so a caller's larger object is never kept or persisted. */
const refOf = ({ workspaceId, databaseId, rowId }: BotTaskRef): BotTaskRef => ({ workspaceId, databaseId, rowId });

/**
 * The stack with `page` on top. A page already in it is returned to, not
 * added twice, so Back never loops and the stack stays as short as the
 * pages it names.
 */
function withPage(stack: readonly BotPage[], page: BotPage): BotPage[] {
  const base = stack.length ? stack : [CHAT];
  const at = base.findIndex((entry) => samePage(entry, page));
  return at >= 0 ? base.slice(0, at + 1) : [...base, page];
}

/** Focus stays only on a conversation that is still on screen. */
function keptFocus(focus: string, panel: BotPanel | null, panes: readonly BotTaskRef[]): string {
  if (focus === BOT_FOCUS_MAIN) return focus;
  if (panes.some((pane) => botTaskKey(pane) === focus)) return focus;
  if (isConversation(panel) && pageKey(panel) === focus) return focus;
  return BOT_FOCUS_MAIN;
}

function reduce(state: BotRouteState, action: BotRouteAction): BotRouteState {
  switch (action.type) {
    case 'selectBot': {
      if (!action.botId) return state;
      if (action.botId === state.hostBotId) return { ...state, focus: BOT_FOCUS_MAIN, stack: [CHAT] };
      // Another Bot's main chat brings its own panel; the panes beside the old host go.
      return { hostBotId: action.botId, focus: BOT_FOCUS_MAIN, panel: state.panel ? TASKS : null, panes: [], stack: [CHAT] };
    }
    case 'openTask': {
      const hostBotId = state.hostBotId ?? action.ownerBotId ?? null;
      if (!hostBotId) return state;
      const task = refOf(action.task);
      const stack = withPage(state.stack, { kind: 'task', task });
      // Already beside the main chat: that pane takes focus, and the panel keeps what it shows.
      if (inPanes(state.panes, task)) return { ...state, hostBotId, focus: botTaskKey(task), stack };
      return { ...state, hostBotId, focus: botTaskKey(task), panel: { kind: 'task', task }, stack };
    }
    case 'openBranch': {
      const hostBotId = state.hostBotId ?? action.ownerBotId ?? null;
      if (!hostBotId || !action.nodeId) return state;
      const panel: BotPanel = { kind: 'branch', nodeId: action.nodeId };
      return { ...state, hostBotId, focus: pageKey(panel), panel, stack: withPage(state.stack, panel) };
    }
    case 'openPanel': {
      if (action.panel === null) {
        // A phone has no closed panel: it returns to the main chat.
        const stack = state.stack.length ? [CHAT] : state.stack;
        return { ...state, panel: null, focus: keptFocus(state.focus, null, state.panes), stack };
      }
      if (!state.hostBotId) return state;
      const panel: BotPanel = { kind: action.panel };
      return { ...state, panel, focus: keptFocus(state.focus, panel, state.panes), stack: withPage(state.stack, panel) };
    }
    case 'promoteTask': {
      if (!state.hostBotId) return state;
      const task = refOf(action.task);
      // A pane over the limit replaces the oldest one; the main chat is not among them.
      const panes = inPanes(state.panes, task) ? state.panes : [...state.panes, task].slice(-BOT_LIMITS.extraPanes);
      const panel = state.panel?.kind === 'task' && sameTask(state.panel.task, task) ? TASKS : state.panel;
      // The panel went back to its list, so the task leaves the way back with everything opened from it.
      const at = state.stack.findIndex((page) => page.kind === 'task' && sameTask(page.task, task));
      const stack = at >= 0 ? state.stack.slice(0, at) : state.stack;
      return { ...state, panes, panel, focus: botTaskKey(task), stack };
    }
    case 'closePane': {
      if (!inPanes(state.panes, action.task)) return state;
      const panes = state.panes.filter((pane) => !sameTask(pane, action.task));
      return { ...state, panes, focus: keptFocus(state.focus, state.panel, panes) };
    }
    case 'focus': {
      const { target } = action;
      const focus = target === BOT_FOCUS_MAIN ? BOT_FOCUS_MAIN : 'nodeId' in target ? botBranchKey(target.nodeId) : botTaskKey(target);
      return { ...state, focus: keptFocus(focus, state.panel, state.panes) === focus ? focus : state.focus };
    }
    case 'back': {
      if (!state.stack.length) return state;
      const stack = state.stack.slice(0, -1);
      const top = stack[stack.length - 1];
      // The panel never keeps a conversation the stack has left.
      const list = isConversation(state.panel) ? TASKS : state.panel;
      if (!top || top.kind === 'chat') return { ...state, stack, panel: list, focus: BOT_FOCUS_MAIN };
      if (!isConversation(top)) return { ...state, stack, panel: top, focus: BOT_FOCUS_MAIN };
      if (top.kind === 'task' && inPanes(state.panes, top.task)) return { ...state, stack, panel: list, focus: pageKey(top) };
      return { ...state, stack, panel: top, focus: pageKey(top) };
    }
    case 'reset':
      return INITIAL_BOT_ROUTE;
  }
}

/** The next state; the same object when the action changes nothing. */
export function botRouteReducer(state: BotRouteState, action: BotRouteAction): BotRouteState {
  const next = reduce(state, action);
  return next === state || JSON.stringify(next) === JSON.stringify(state) ? state : next;
}

/** Whether Back has a page to return to (the Bot list is the last one). */
export const botRouteCanBack = (state: BotRouteState): boolean => state.stack.length > 0;

/**
 * The page the panel's Back returns to while it shows a task or a branch:
 * Tasks, the ledger, the main chat (a task opened from a receipt, a branch
 * from its row under a reply), or the task or branch it was opened from.
 * Null when the panel shows neither.
 */
export function botPanelBackPage(state: BotRouteState): BotPage | null {
  const { panel } = state;
  if (!isConversation(panel)) return null;
  const at = state.stack.findIndex((page) => samePage(page, panel));
  return at > 0 ? state.stack[at - 1] : null;
}

// ---------------------------------------------------------------- per window

/** Kept per window and across a reload, as the pane layout is (state/paneState.ts). */
export const BOT_ROUTE_STORAGE_KEY = 'michi:bots:route';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function parseTask(value: unknown): BotTaskRef | null {
  if (!isRecord(value)) return null;
  const { workspaceId, databaseId, rowId } = value;
  return typeof workspaceId === 'string' && typeof databaseId === 'string' && typeof rowId === 'string' && workspaceId && databaseId && rowId
    ? { workspaceId, databaseId, rowId } : null;
}

function parsePage(value: unknown): BotPage | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'chat' || value.kind === 'tasks' || value.kind === 'ledger') return { kind: value.kind };
  if (value.kind === 'branch') return typeof value.nodeId === 'string' && value.nodeId ? { kind: 'branch', nodeId: value.nodeId } : null;
  const task = value.kind === 'task' ? parseTask(value.task) : null;
  return task ? { kind: 'task', task } : null;
}

/** A stored route as a valid state: anything malformed falls back to the start, piece by piece. */
export function parseBotRoute(value: unknown): BotRouteState {
  if (!isRecord(value) || typeof value.hostBotId !== 'string' || !value.hostBotId) return INITIAL_BOT_ROUTE;
  const panes: BotTaskRef[] = [];
  for (const entry of Array.isArray(value.panes) ? value.panes : []) {
    const task = parseTask(entry);
    if (task && !inPanes(panes, task)) panes.push(task);
  }
  const page = value.panel === null ? null : parsePage(value.panel);
  const panel = value.panel === null ? null : page && page.kind !== 'chat' ? page : TASKS;
  const pages = (Array.isArray(value.stack) ? value.stack : []).map(parsePage);
  let stack: BotPage[] = [];
  if (pages.length && pages.every((entry): entry is BotPage => entry !== null) && pages[0].kind === 'chat') {
    for (const entry of pages.slice(1)) if (entry.kind !== 'chat') stack = withPage(stack, entry);
    if (!stack.length) stack = [CHAT];
  }
  const kept = panes.slice(-BOT_LIMITS.extraPanes);
  return {
    hostBotId: value.hostBotId,
    focus: keptFocus(typeof value.focus === 'string' ? value.focus : BOT_FOCUS_MAIN, panel, kept),
    panel,
    panes: kept,
    stack,
  };
}

function readStored(): BotRouteState {
  try {
    const raw = window.sessionStorage.getItem(BOT_ROUTE_STORAGE_KEY);
    return raw ? parseBotRoute(JSON.parse(raw)) : INITIAL_BOT_ROUTE;
  } catch {
    return INITIAL_BOT_ROUTE;
  }
}

function writeStored(state: BotRouteState): void {
  try {
    window.sessionStorage.setItem(BOT_ROUTE_STORAGE_KEY, JSON.stringify(state));
  } catch { /* quota or disabled storage: the route lasts until the reload */ }
}

let current: BotRouteState | null = null;
const listeners = new Set<() => void>();

/** This window's route. */
export function getBotRoute(): BotRouteState {
  current ??= readStored();
  return current;
}

/** Applies one action to this window's route and keeps the result for a reload. */
export function dispatchBotRoute(action: BotRouteAction): void {
  const previous = getBotRoute();
  const next = botRouteReducer(previous, action);
  if (next === previous) return;
  current = next;
  writeStored(next);
  for (const listener of [...listeners]) listener();
}

export function subscribeBotRoute(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useBotRoute(): BotRouteState {
  return useSyncExternalStore(subscribeBotRoute, getBotRoute, getBotRoute);
}

/** @testonly Forgets the route held in memory, so the next read comes from storage, as after a reload. */
export function forgetBotRouteForTests(): void {
  current = null;
}
