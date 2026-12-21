import { beforeEach, describe, expect, it } from 'vitest';
import { BOT_LIMITS, botTaskKey, type BotTaskRef } from 'michi-shared';
import {
  BOT_FOCUS_MAIN, BOT_ROUTE_STORAGE_KEY, INITIAL_BOT_ROUTE, botBranchKey, botPanelBackPage, botRouteCanBack, botRouteReducer,
  dispatchBotRoute, forgetBotRouteForTests, getBotRoute, parseBotRoute, subscribeBotRoute,
  type BotRouteAction, type BotRouteState,
} from './botRoute';

const task = (rowId: string, workspaceId = 'w1'): BotTaskRef => ({ workspaceId, databaseId: 'tasks', rowId });
const A = task('a');
const B = task('b');
const C = task('c');
/** A task of another Bot, in another workspace. */
const FOREIGN = task('review', 'w2');

const run = (actions: BotRouteAction[], from: BotRouteState = INITIAL_BOT_ROUTE) => actions.reduce(botRouteReducer, from);
const builder = run([{ type: 'selectBot', botId: 'builder' }]);
const pages = (state: BotRouteState) => state.stack.map((page) => (
  page.kind === 'task' ? botTaskKey(page.task) : page.kind === 'branch' ? botBranchKey(page.nodeId) : page.kind));
/** The one page a phone shows: the top of the stack, the Bot list under it. */
const botPhonePage = (state: BotRouteState) => state.stack[state.stack.length - 1] ?? { kind: 'bots' };

describe('botRoute: the host Bot', () => {
  it('starts with no host, the Tasks panel ready and the Bot list as the phone page', () => {
    expect(INITIAL_BOT_ROUTE).toEqual({ hostBotId: null, focus: BOT_FOCUS_MAIN, panel: { kind: 'tasks' }, panes: [], stack: [] });
    expect(botPhonePage(INITIAL_BOT_ROUTE)).toEqual({ kind: 'bots' });
    expect(botRouteCanBack(INITIAL_BOT_ROUTE)).toBe(false);
  });

  it('selects a Bot: its main chat has focus and is the one phone page above the list', () => {
    expect(builder).toEqual({ hostBotId: 'builder', focus: BOT_FOCUS_MAIN, panel: { kind: 'tasks' }, panes: [], stack: [{ kind: 'chat' }] });
    expect(botPhonePage(builder)).toEqual({ kind: 'chat' });
  });

  it('switches Bots: the panes beside the old host go, an open task gives way to Tasks, a closed panel stays closed', () => {
    const busy = run([{ type: 'openTask', task: A }, { type: 'promoteTask', task: A }, { type: 'openTask', task: B }], builder);
    const reviewer = botRouteReducer(busy, { type: 'selectBot', botId: 'reviewer' });
    expect(reviewer).toEqual({ hostBotId: 'reviewer', focus: BOT_FOCUS_MAIN, panel: { kind: 'tasks' }, panes: [], stack: [{ kind: 'chat' }] });
    const closed = run([{ type: 'openPanel', panel: null }, { type: 'selectBot', botId: 'reviewer' }], builder);
    expect(closed.panel).toBeNull();
  });

  it('selecting the host again keeps its panes and panel and returns the phone to the main chat', () => {
    const busy = run([{ type: 'openTask', task: A }, { type: 'promoteTask', task: A }, { type: 'openTask', task: B }], builder);
    const again = botRouteReducer(busy, { type: 'selectBot', botId: 'builder' });
    expect(again.panes).toEqual([A]);
    expect(again.panel).toEqual({ kind: 'task', task: B });
    expect(again.focus).toBe(BOT_FOCUS_MAIN);
    expect(pages(again)).toEqual(['chat']);
  });

  it('resets when the host is gone', () => {
    expect(run([{ type: 'openTask', task: A }, { type: 'reset' }], builder)).toBe(INITIAL_BOT_ROUTE);
  });
});

describe('botRoute: opening a task (D6, D8, D13)', () => {
  it('opens in the host’s panel and takes focus; the main chat stays', () => {
    const state = botRouteReducer(builder, { type: 'openTask', task: A });
    expect(state.hostBotId).toBe('builder');
    expect(state.panel).toEqual({ kind: 'task', task: A });
    expect(state.panes).toEqual([]);
    expect(state.focus).toBe(botTaskKey(A));
  });

  it('keeps the host for another Bot’s task, even when its owner is named', () => {
    const state = botRouteReducer(builder, { type: 'openTask', task: FOREIGN, ownerBotId: 'reviewer' });
    expect(state.hostBotId).toBe('builder');
    expect(state.panel).toEqual({ kind: 'task', task: FOREIGN });
    expect(pages(state)).toEqual(['chat', botTaskKey(FOREIGN)]);
  });

  it('takes the task’s owner as host only when there is none, and does nothing without either', () => {
    expect(botRouteReducer(INITIAL_BOT_ROUTE, { type: 'openTask', task: A })).toBe(INITIAL_BOT_ROUTE);
    const state = botRouteReducer(INITIAL_BOT_ROUTE, { type: 'openTask', task: A, ownerBotId: 'reviewer' });
    expect(state.hostBotId).toBe('reviewer');
    expect(pages(state)).toEqual(['chat', botTaskKey(A)]);
  });

  it('focuses a task that already has a pane instead of showing it twice', () => {
    const promoted = run([{ type: 'openTask', task: A }, { type: 'promoteTask', task: A }, { type: 'focus', target: BOT_FOCUS_MAIN }], builder);
    const state = botRouteReducer(promoted, { type: 'openTask', task: A });
    expect(state.panes).toEqual([A]);
    expect(state.panel).toEqual({ kind: 'tasks' });
    expect(state.focus).toBe(botTaskKey(A));
  });

  it('stores only the task’s identity', () => {
    const wide = { ...A, title: 'Fix phone keyboard' } as BotTaskRef;
    expect(botRouteReducer(builder, { type: 'openTask', task: wide }).panel).toEqual({ kind: 'task', task: A });
  });
});

describe('botRoute: opening a branch of a Bot’s conversation (owner 2026-12-18)', () => {
  const BRANCH = { kind: 'branch', nodeId: 'n-branch' } as const;

  it('opens in the host’s panel and takes focus; the main chat, its host and the panes beside it stay', () => {
    const beside = run([{ type: 'openTask', task: A }, { type: 'promoteTask', task: A }], builder);
    const state = botRouteReducer(beside, { type: 'openBranch', nodeId: 'n-branch', ownerBotId: 'reviewer' });
    expect(state.hostBotId).toBe('builder');
    expect(state.panel).toEqual(BRANCH);
    expect(state.panes).toEqual([A]);
    expect(state.focus).toBe(botBranchKey('n-branch'));
  });

  it('takes the branch’s Bot as host only when there is none, and does nothing without either', () => {
    expect(botRouteReducer(INITIAL_BOT_ROUTE, { type: 'openBranch', nodeId: 'n-branch' })).toBe(INITIAL_BOT_ROUTE);
    const state = botRouteReducer(INITIAL_BOT_ROUTE, { type: 'openBranch', nodeId: 'n-branch', ownerBotId: 'reviewer' });
    expect(state.hostBotId).toBe('reviewer');
    expect(pages(state)).toEqual(['chat', botBranchKey('n-branch')]);
  });

  it('Back returns the panel to what it showed before: Tasks, the ledger, or the task the branch was opened from', () => {
    const fromMain = botRouteReducer(builder, { type: 'openBranch', nodeId: 'n-branch' });
    expect(botPanelBackPage(fromMain)).toEqual({ kind: 'chat' });
    expect(botRouteReducer(fromMain, { type: 'back' })).toMatchObject({ panel: { kind: 'tasks' }, focus: BOT_FOCUS_MAIN });

    const fromLedger = run([{ type: 'openPanel', panel: 'ledger' }, { type: 'openBranch', nodeId: 'n-branch' }], builder);
    expect(botPanelBackPage(fromLedger)).toEqual({ kind: 'ledger' });
    expect(botRouteReducer(fromLedger, { type: 'back' }).panel).toEqual({ kind: 'ledger' });

    const fromTask = run([{ type: 'openPanel', panel: 'tasks' }, { type: 'openTask', task: A }, { type: 'openBranch', nodeId: 'n-branch' }], builder);
    expect(pages(fromTask)).toEqual(['chat', 'tasks', botTaskKey(A), botBranchKey('n-branch')]);
    expect(botPanelBackPage(fromTask)).toEqual({ kind: 'task', task: A });
    expect(botRouteReducer(fromTask, { type: 'back' })).toMatchObject({ panel: { kind: 'task', task: A }, focus: botTaskKey(A) });
  });

  it('a branch of a branch returns to the branch above it, and a branch already under the top is returned to', () => {
    const state = run([{ type: 'openBranch', nodeId: 'n-branch' }, { type: 'openBranch', nodeId: 'n-deeper' }], builder);
    expect(botPanelBackPage(state)).toEqual(BRANCH);
    const back = botRouteReducer(state, { type: 'back' });
    expect(back).toMatchObject({ panel: BRANCH, focus: botBranchKey('n-branch') });
    const again = run([{ type: 'openBranch', nodeId: 'n-deeper' }, { type: 'openBranch', nodeId: 'n-branch' }], back);
    expect(pages(again)).toEqual(['chat', botBranchKey('n-branch')]);
  });

  it('keeps focus on the branch while the panel shows it, and gives it back to the main chat when it leaves', () => {
    const open = botRouteReducer(builder, { type: 'openBranch', nodeId: 'n-branch' });
    const main = botRouteReducer(open, { type: 'focus', target: BOT_FOCUS_MAIN });
    expect(main.focus).toBe(BOT_FOCUS_MAIN);
    expect(botRouteReducer(main, { type: 'focus', target: { nodeId: 'n-branch' } }).focus).toBe(botBranchKey('n-branch'));
    expect(botRouteReducer(main, { type: 'focus', target: { nodeId: 'n-other' } })).toBe(main);
    expect(botRouteReducer(open, { type: 'openPanel', panel: 'tasks' }).focus).toBe(BOT_FOCUS_MAIN);
    expect(botRouteReducer(open, { type: 'openPanel', panel: null })).toMatchObject({ panel: null, focus: BOT_FOCUS_MAIN });
    // Another Bot's main chat brings its own panel: the branch does not follow.
    expect(botRouteReducer(open, { type: 'selectBot', botId: 'reviewer' }).panel).toEqual({ kind: 'tasks' });
  });

  it('is a page on a phone: it pushes onto the stack and Back pops it', () => {
    const state = run([{ type: 'openPanel', panel: 'tasks' }, { type: 'openTask', task: A }, { type: 'openBranch', nodeId: 'n-branch' }], builder);
    expect(botPhonePage(state)).toEqual(BRANCH);
    expect(botPhonePage(botRouteReducer(state, { type: 'back' }))).toEqual({ kind: 'task', task: A });
  });

  it('survives a reload, and a stored branch without its conversation is dropped', () => {
    const state = run([{ type: 'openBranch', nodeId: 'n-branch' }], builder);
    expect(parseBotRoute(JSON.parse(JSON.stringify(state)))).toEqual(state);
    const broken = parseBotRoute({ hostBotId: 'builder', focus: botBranchKey('n-branch'), panel: { kind: 'branch' }, panes: [], stack: [{ kind: 'chat' }, { kind: 'branch' }] });
    expect(broken).toEqual({ hostBotId: 'builder', focus: BOT_FOCUS_MAIN, panel: { kind: 'tasks' }, panes: [], stack: [] });
  });
});

describe('botRoute: the panel', () => {
  it('shows Tasks or the ledger, and closes', () => {
    const ledger = botRouteReducer(builder, { type: 'openPanel', panel: 'ledger' });
    expect(ledger.panel).toEqual({ kind: 'ledger' });
    expect(botRouteReducer(ledger, { type: 'openPanel', panel: 'tasks' }).panel).toEqual({ kind: 'tasks' });
    expect(botRouteReducer(ledger, { type: 'openPanel', panel: null }).panel).toBeNull();
  });

  it('returns focus to the main chat when the task that had it leaves the panel', () => {
    const open = botRouteReducer(builder, { type: 'openTask', task: A });
    expect(botRouteReducer(open, { type: 'openPanel', panel: 'tasks' }).focus).toBe(BOT_FOCUS_MAIN);
    expect(botRouteReducer(open, { type: 'openPanel', panel: null }).focus).toBe(BOT_FOCUS_MAIN);
  });

  it('needs a host to open', () => {
    expect(botRouteReducer(INITIAL_BOT_ROUTE, { type: 'openPanel', panel: 'ledger' })).toBe(INITIAL_BOT_ROUTE);
  });

  it('names the page its Back returns to', () => {
    expect(botPanelBackPage(builder)).toBeNull();
    const fromReceipt = botRouteReducer(builder, { type: 'openTask', task: A });
    expect(botPanelBackPage(fromReceipt)).toEqual({ kind: 'chat' });
    const fromTasks = run([{ type: 'openPanel', panel: 'tasks' }, { type: 'openTask', task: A }], builder);
    expect(botPanelBackPage(fromTasks)).toEqual({ kind: 'tasks' });
    const fromTask = botRouteReducer(fromTasks, { type: 'openTask', task: B });
    expect(botPanelBackPage(fromTask)).toEqual({ kind: 'task', task: A });
  });
});

describe('botRoute: promoted panes (D8, G03)', () => {
  const promote = (tasks: BotTaskRef[], from = builder) =>
    run(tasks.flatMap((entry): BotRouteAction[] => [{ type: 'openTask', task: entry }, { type: 'promoteTask', task: entry }]), from);

  it('moves the task from the panel to a pane beside the main chat; Tasks returns', () => {
    const state = promote([A]);
    expect(state.panes).toEqual([A]);
    expect(state.panel).toEqual({ kind: 'tasks' });
    expect(state.focus).toBe(botTaskKey(A));
    expect(state.hostBotId).toBe('builder');
  });

  it(`holds at most ${BOT_LIMITS.extraPanes}: one more replaces the oldest, never the main chat`, () => {
    const state = promote([A, B, C]);
    expect(BOT_LIMITS.extraPanes).toBe(2);
    expect(state.panes).toEqual([B, C]);
    expect(state.hostBotId).toBe('builder');
    expect(state.focus).toBe(botTaskKey(C));
  });

  it('does not add a task twice: promoting it again only focuses it', () => {
    const state = run([{ type: 'focus', target: BOT_FOCUS_MAIN }, { type: 'promoteTask', task: A }], promote([A, B]));
    expect(state.panes).toEqual([A, B]);
    expect(state.focus).toBe(botTaskKey(A));
  });

  it('leaves the panel alone when the promoted task is not the one it shows', () => {
    const state = run([{ type: 'openTask', task: A }, { type: 'promoteTask', task: B }], builder);
    expect(state.panel).toEqual({ kind: 'task', task: A });
    expect(state.panes).toEqual([B]);
  });

  it('closes a pane without touching the others; focus falls back to the main chat', () => {
    const state = botRouteReducer(promote([A, B]), { type: 'closePane', task: B });
    expect(state.panes).toEqual([A]);
    expect(state.focus).toBe(BOT_FOCUS_MAIN);
    const other = run([{ type: 'focus', target: A }, { type: 'closePane', task: B }], promote([A, B]));
    expect(other.focus).toBe(botTaskKey(A));
    expect(botRouteReducer(state, { type: 'closePane', task: C })).toBe(state);
  });

  it('needs a host', () => {
    expect(botRouteReducer(INITIAL_BOT_ROUTE, { type: 'promoteTask', task: A })).toBe(INITIAL_BOT_ROUTE);
  });
});

describe('botRoute: focus', () => {
  it('moves between the conversations on screen and ignores one that is not', () => {
    const state = run([{ type: 'openTask', task: A }, { type: 'promoteTask', task: A }, { type: 'openTask', task: B }], builder);
    expect(state.focus).toBe(botTaskKey(B));
    expect(botRouteReducer(state, { type: 'focus', target: A }).focus).toBe(botTaskKey(A));
    expect(botRouteReducer(state, { type: 'focus', target: BOT_FOCUS_MAIN }).focus).toBe(BOT_FOCUS_MAIN);
    expect(botRouteReducer(state, { type: 'focus', target: C })).toBe(state);
  });

  it('returns the same state when nothing changes, so nothing renders or is written', () => {
    expect(botRouteReducer(builder, { type: 'focus', target: BOT_FOCUS_MAIN })).toBe(builder);
    expect(botRouteReducer(builder, { type: 'selectBot', botId: 'builder' })).toBe(builder);
    expect(botRouteReducer(builder, { type: 'openPanel', panel: 'tasks' })).not.toBe(builder);
  });
});

describe('botRoute: the phone’s pages and Back (A17)', () => {
  it('walks Bot list → main chat → Tasks → task and back, one page at a time', () => {
    const atTask = run([{ type: 'openPanel', panel: 'tasks' }, { type: 'openTask', task: A }], builder);
    expect(pages(atTask)).toEqual(['chat', 'tasks', botTaskKey(A)]);
    expect(botPhonePage(atTask)).toEqual({ kind: 'task', task: A });

    const atTasks = botRouteReducer(atTask, { type: 'back' });
    expect(botPhonePage(atTasks)).toEqual({ kind: 'tasks' });
    expect(atTasks.panel).toEqual({ kind: 'tasks' });
    expect(atTasks.focus).toBe(BOT_FOCUS_MAIN);

    const atChat = botRouteReducer(atTasks, { type: 'back' });
    expect(botPhonePage(atChat)).toEqual({ kind: 'chat' });
    expect(botRouteCanBack(atChat)).toBe(true);

    const atList = botRouteReducer(atChat, { type: 'back' });
    expect(botPhonePage(atList)).toEqual({ kind: 'bots' });
    expect(atList.hostBotId).toBe('builder');
    expect(botRouteCanBack(atList)).toBe(false);
    expect(botRouteReducer(atList, { type: 'back' })).toBe(atList);
  });

  it('returns from a task opened in the main chat to the main chat, not to Tasks', () => {
    const state = run([{ type: 'openTask', task: A }, { type: 'back' }], builder);
    expect(botPhonePage(state)).toEqual({ kind: 'chat' });
    expect(state.panel).toEqual({ kind: 'tasks' });
  });

  it('returns from another Bot’s task to the host’s page it was opened from', () => {
    const state = run([{ type: 'openPanel', panel: 'tasks' }, { type: 'openTask', task: FOREIGN, ownerBotId: 'reviewer' }, { type: 'back' }], builder);
    expect(state.hostBotId).toBe('builder');
    expect(botPhonePage(state)).toEqual({ kind: 'tasks' });
  });

  it('returns from a task opened inside another task to that task', () => {
    const state = run([{ type: 'openPanel', panel: 'tasks' }, { type: 'openTask', task: A }, { type: 'openTask', task: B }, { type: 'back' }], builder);
    expect(botPhonePage(state)).toEqual({ kind: 'task', task: A });
    expect(state.panel).toEqual({ kind: 'task', task: A });
    expect(state.focus).toBe(botTaskKey(A));
  });

  it('goes back to a page already under the top instead of stacking it again', () => {
    const state = run([{ type: 'openPanel', panel: 'tasks' }, { type: 'openTask', task: A }, { type: 'openTask', task: B }, { type: 'openTask', task: A }], builder);
    expect(pages(state)).toEqual(['chat', 'tasks', botTaskKey(A)]);
    const tasks = botRouteReducer(state, { type: 'openPanel', panel: 'tasks' });
    expect(pages(tasks)).toEqual(['chat', 'tasks']);
  });

  it('puts the main chat under a task opened from the Bot list', () => {
    const atList = run([{ type: 'back' }], builder);
    const state = botRouteReducer(atList, { type: 'openTask', task: A });
    expect(pages(state)).toEqual(['chat', botTaskKey(A)]);
  });

  it('closing the panel returns the phone to the main chat', () => {
    const state = run([{ type: 'openPanel', panel: 'tasks' }, { type: 'openTask', task: A }, { type: 'openPanel', panel: null }], builder);
    expect(pages(state)).toEqual(['chat']);
  });

  it('a promoted task leaves the way back, with what was opened from it', () => {
    const state = run([{ type: 'openPanel', panel: 'tasks' }, { type: 'openTask', task: A }, { type: 'openTask', task: B }, { type: 'promoteTask', task: A }], builder);
    expect(pages(state)).toEqual(['chat', 'tasks']);
  });

  it('Back onto a task that has a pane focuses the pane and leaves the panel on its list', () => {
    const state = run([
      { type: 'openTask', task: A }, { type: 'promoteTask', task: A },
      { type: 'openTask', task: A }, { type: 'openTask', task: B }, { type: 'back' },
    ], builder);
    expect(state.focus).toBe(botTaskKey(A));
    expect(state.panel).toEqual({ kind: 'tasks' });
    expect(state.panes).toEqual([A]);
  });
});

describe('botRoute: kept per window (sessionStorage)', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    forgetBotRouteForTests();
  });

  it('writes each change and reads it back after a reload', () => {
    expect(getBotRoute()).toBe(INITIAL_BOT_ROUTE);
    dispatchBotRoute({ type: 'selectBot', botId: 'builder' });
    dispatchBotRoute({ type: 'openTask', task: A });
    dispatchBotRoute({ type: 'promoteTask', task: A });
    const before = getBotRoute();
    expect(JSON.parse(window.sessionStorage.getItem(BOT_ROUTE_STORAGE_KEY)!)).toEqual(before);
    forgetBotRouteForTests();
    expect(getBotRoute()).toEqual(before);
    expect(getBotRoute()).not.toBe(before);
  });

  it('tells subscribers only when the route changed', () => {
    let calls = 0;
    const stop = subscribeBotRoute(() => { calls += 1; });
    dispatchBotRoute({ type: 'selectBot', botId: 'builder' });
    dispatchBotRoute({ type: 'selectBot', botId: 'builder' });
    expect(calls).toBe(1);
    stop();
    dispatchBotRoute({ type: 'openPanel', panel: 'ledger' });
    expect(calls).toBe(1);
  });

  it('starts over from anything it cannot read', () => {
    window.sessionStorage.setItem(BOT_ROUTE_STORAGE_KEY, '{not json');
    expect(getBotRoute()).toBe(INITIAL_BOT_ROUTE);
    expect(parseBotRoute(null)).toBe(INITIAL_BOT_ROUTE);
    expect(parseBotRoute({ hostBotId: 7 })).toBe(INITIAL_BOT_ROUTE);
  });

  it('repairs a stored route: the pane limit, duplicates, a stack without its main chat, a lost focus', () => {
    const repaired = parseBotRoute({
      hostBotId: 'builder',
      focus: 'w1/tasks/gone',
      panel: { kind: 'chat' },
      panes: [A, A, B, C, { workspaceId: 'w1' }],
      stack: [{ kind: 'tasks' }, { kind: 'task', task: A }],
    });
    expect(repaired).toEqual({ hostBotId: 'builder', focus: BOT_FOCUS_MAIN, panel: { kind: 'tasks' }, panes: [B, C], stack: [] });
    const kept = parseBotRoute({
      hostBotId: 'builder', focus: botTaskKey(A), panel: null, panes: [A],
      stack: [{ kind: 'chat' }, { kind: 'tasks' }, { kind: 'task', task: A }, { kind: 'task', task: A }],
    });
    expect(kept).toEqual({
      hostBotId: 'builder', focus: botTaskKey(A), panel: null, panes: [A],
      stack: [{ kind: 'chat' }, { kind: 'tasks' }, { kind: 'task', task: A }],
    });
  });
});
