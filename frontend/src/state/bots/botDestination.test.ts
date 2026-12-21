import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotListItem, BotNodeBindingDto, BotTaskRef } from 'michi-shared';
import { backendEntityId } from '../../config/backendIdentity';
import { navPageEvent } from '../appEvents';
import { botDestinationIn, openBotConversation, registerBotDestinationLookup, revealBotConversation, type BotDestination } from './botDestination';
import { botBranchKey, dispatchBotRoute, forgetBotRouteForTests, getBotRoute } from './botRoute';
import { resetBotStoreForTests, type BotStoreState } from './botStore';

const jumps = vi.hoisted(() => ({ requestMessageJump: vi.fn() }));
vi.mock('../sourceNav/sourceNav', () => jumps);
const api = vi.hoisted(() => ({ fetchBotNodeBinding: vi.fn(), fetchBots: vi.fn() }));
vi.mock('../../services/api/bots', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../services/api/bots')>(),
  fetchBotNodeBinding: api.fetchBotNodeBinding,
  fetchBots: api.fetchBots,
}));

const TASK: BotTaskRef = { workspaceId: 'w2', databaseId: 'tasks', rowId: 'review' };
const DESTINATIONS: Record<string, BotDestination> = {
  'reviewer-task': { kind: 'task', botId: 'reviewer', task: TASK },
  'reviewer-main': { kind: 'main', botId: 'reviewer' },
  'reviewer-task-branch': { kind: 'branch', botId: 'reviewer', nodeId: 'reviewer-task-branch' },
  'builder-main-branch': { kind: 'branch', botId: 'builder', nodeId: 'builder-main-branch' },
};

describe('openBotConversation (D13)', () => {
  let remove: () => void = () => {};
  beforeEach(() => {
    remove();
    window.sessionStorage.clear();
    forgetBotRouteForTests();
    jumps.requestMessageJump.mockClear();
    dispatchBotRoute({ type: 'selectBot', botId: 'builder' });
    remove = registerBotDestinationLookup((nodeId) => DESTINATIONS[nodeId] ?? null);
  });
  afterEach(() => remove());

  it('opens a Bot task in the current host’s panel, whoever owns it', () => {
    expect(openBotConversation('reviewer-task')).toBe(true);
    expect(getBotRoute().hostBotId).toBe('builder');
    expect(getBotRoute().panel).toEqual({ kind: 'task', task: TASK });
    expect(jumps.requestMessageJump).not.toHaveBeenCalled();
  });

  it('carries a message target to the task’s conversation', () => {
    expect(openBotConversation('reviewer-task', { messageId: 'm7' })).toBe(true);
    expect(jumps.requestMessageJump).toHaveBeenCalledWith('reviewer-task', 'm7');
  });

  it('opens a Bot’s main chat as that Bot', () => {
    expect(openBotConversation('reviewer-main')).toBe(true);
    expect(getBotRoute().hostBotId).toBe('reviewer');
  });

  it('opens a branch in the current host’s panel, a task’s and a main chat’s alike, with Back to what the panel showed (owner 2026-12-18)', () => {
    dispatchBotRoute({ type: 'openTask', task: TASK, ownerBotId: 'reviewer' });
    expect(openBotConversation('reviewer-task-branch', { messageId: 'm2' })).toBe(true);
    expect(getBotRoute()).toMatchObject({ hostBotId: 'builder', panel: { kind: 'branch', nodeId: 'reviewer-task-branch' }, focus: botBranchKey('reviewer-task-branch') });
    expect(jumps.requestMessageJump).toHaveBeenCalledWith('reviewer-task-branch', 'm2');
    dispatchBotRoute({ type: 'back' });
    expect(getBotRoute().panel).toEqual({ kind: 'task', task: TASK });

    expect(openBotConversation('builder-main-branch')).toBe(true);
    expect(getBotRoute()).toMatchObject({ hostBotId: 'builder', panel: { kind: 'branch', nodeId: 'builder-main-branch' } });
    dispatchBotRoute({ type: 'back' });
    expect(getBotRoute().panel).toEqual({ kind: 'task', task: TASK });
  });

  it('leaves every other conversation to its ordinary destination', () => {
    const before = getBotRoute();
    expect(openBotConversation('ordinary-chat', { messageId: 'm1' })).toBe(false);
    expect(getBotRoute()).toBe(before);
    expect(jumps.requestMessageJump).not.toHaveBeenCalled();
  });

  it('knows no Bot conversation until a lookup is registered, and again once it is removed', () => {
    remove();
    expect(openBotConversation('reviewer-task')).toBe(false);
  });
});

describe('revealBotConversation (owner 2026-12-18: from a notification, Today, a link or search)', () => {
  const bot = (id: string): BotListItem => ({ id, mainNodeId: `${id}-main`, archivedAt: null }) as BotListItem;
  const BINDINGS: Record<string, BotNodeBindingDto | null> = {
    'reviewer-task': { botId: 'reviewer', role: 'task', task: TASK },
    'reviewer-main': { botId: 'reviewer', role: 'main', task: null },
    'reviewer-branch': { botId: 'reviewer', role: 'branch', task: TASK },
    'reviewer-main-branch': { botId: 'reviewer', role: 'branch', task: null },
    'retired-branch': { botId: 'retired', role: 'branch', task: null },
    'retired-main': { botId: 'retired', role: 'main', task: null },
  };
  let pages: string[] = [];
  let stopListening = () => {};
  const ordinary = vi.fn();
  /** The open is taken at once and lands after the backend answered. */
  const reveal = async (nodeId: string, opts: { messageId?: string } = {}) => {
    const taken = revealBotConversation(nodeId, { botId: 'reviewer', ...opts, ordinary });
    await vi.waitFor(() => expect(pages.length + ordinary.mock.calls.length).toBeGreaterThan(0));
    return taken;
  };

  beforeEach(() => {
    window.sessionStorage.clear();
    forgetBotRouteForTests();
    resetBotStoreForTests();
    jumps.requestMessageJump.mockClear();
    ordinary.mockClear();
    api.fetchBotNodeBinding.mockReset().mockImplementation(async (nodeId: string) => BINDINGS[nodeId] ?? null);
    api.fetchBots.mockReset().mockResolvedValue([bot('builder'), bot('reviewer')]);
    pages = [];
    stopListening = navPageEvent.subscribe(({ page }) => { pages.push(page); });
  });
  afterEach(() => stopListening());

  it('shows the Bots area with a task session in the current host’s panel, whoever owns it (D6, D13)', async () => {
    dispatchBotRoute({ type: 'selectBot', botId: 'builder' });
    expect(await reveal('reviewer-task', { messageId: 'm7' })).toBe(true);
    expect(pages).toEqual(['bots']);
    expect(getBotRoute().hostBotId).toBe('builder');
    expect(getBotRoute().panel).toEqual({ kind: 'task', task: TASK });
    expect(jumps.requestMessageJump).toHaveBeenCalledWith('reviewer-task', 'm7');
    expect(ordinary).not.toHaveBeenCalled();
  });

  it('with no host yet, a task opens under its own Bot; a main chat opens as that Bot', async () => {
    expect(await reveal('reviewer-task')).toBe(true);
    expect(getBotRoute()).toMatchObject({ hostBotId: 'reviewer', panel: { kind: 'task', task: TASK } });
    dispatchBotRoute({ type: 'selectBot', botId: 'builder' });
    pages = [];
    expect(await reveal('reviewer-main')).toBe(true);
    expect(pages).toEqual(['bots']);
    expect(getBotRoute()).toMatchObject({ hostBotId: 'reviewer', focus: 'main' });
  });

  it('shows the Bots area with a branch in the host’s panel, a task’s and a main chat’s alike: never the ordinary way (owner 2026-12-18)', async () => {
    dispatchBotRoute({ type: 'selectBot', botId: 'builder' });
    for (const nodeId of ['reviewer-branch', 'reviewer-main-branch']) {
      pages = [];
      expect(await reveal(nodeId, { messageId: 'm4' })).toBe(true);
      expect(pages).toEqual(['bots']);
      expect(getBotRoute()).toMatchObject({ hostBotId: 'builder', panel: { kind: 'branch', nodeId }, focus: botBranchKey(nodeId) });
      expect(jumps.requestMessageJump).toHaveBeenCalledWith(nodeId, 'm4');
    }
    expect(ordinary).not.toHaveBeenCalled();
  });

  it('with no host yet, a branch opens under its own Bot, over that Bot’s main chat', async () => {
    expect(await reveal('reviewer-main-branch')).toBe(true);
    expect(getBotRoute()).toMatchObject({
      hostBotId: 'reviewer', panel: { kind: 'branch', nodeId: 'reviewer-main-branch' },
      stack: [{ kind: 'chat' }, { kind: 'branch', nodeId: 'reviewer-main-branch' }],
    });
  });

  it('answers from what Bot mode has read while it is on screen, so a branch made a moment ago opens before the backend knows it', () => {
    dispatchBotRoute({ type: 'selectBot', botId: 'builder' });
    api.fetchBotNodeBinding.mockRejectedValue(new Error('404'));
    const remove = registerBotDestinationLookup((nodeId) => (nodeId === 'new-branch' ? { kind: 'branch', botId: 'builder', nodeId } : null));
    try {
      expect(revealBotConversation('new-branch', { botId: 'builder', ordinary })).toBe(true);
    } finally {
      remove();
    }
    expect(pages).toEqual(['bots']);
    expect(getBotRoute().panel).toEqual({ kind: 'branch', nodeId: 'new-branch' });
    expect(api.fetchBotNodeBinding).not.toHaveBeenCalled();
    expect(ordinary).not.toHaveBeenCalled();
  });

  it('leaves a conversation with no Bot, and another machine’s, to the caller without asking the backend', () => {
    expect(revealBotConversation('ordinary-chat', { botId: null, ordinary })).toBe(false);
    expect(revealBotConversation(backendEntityId('remote-1', 'reviewer-task'), { botId: 'reviewer', ordinary })).toBe(false);
    expect(api.fetchBotNodeBinding).not.toHaveBeenCalled();
    expect(ordinary).not.toHaveBeenCalled();
    expect(pages).toEqual([]);
  });

  it('opens what Bot mode has no place for the ordinary way: an archived Bot’s chat or branch, a failed read', async () => {
    const before = getBotRoute();
    for (const nodeId of ['retired-main', 'retired-branch']) {
      ordinary.mockClear();
      expect(await reveal(nodeId)).toBe(true);
      expect(ordinary).toHaveBeenCalledTimes(1);
    }
    ordinary.mockClear();
    api.fetchBotNodeBinding.mockRejectedValue(new Error('offline'));
    expect(await reveal('reviewer-task')).toBe(true);
    expect(ordinary).toHaveBeenCalledTimes(1);
    expect(pages).toEqual([]);
    expect(getBotRoute()).toBe(before);
  });
});

describe('botDestinationIn: what this window has read', () => {
  const bot = (id: string) => ({ id, mainNodeId: `${id}-main` }) as BotListItem;
  const task = { botId: 'reviewer', ref: TASK, sessionNodeId: 'review-session', conversationIds: ['review-session', 'linked-in-pages'] };
  const store = {
    bots: { bots: [bot('builder'), bot('reviewer')], status: 'ready' },
    tasks: { reviewer: { tasks: [task], outgoing: [], status: 'ready' } },
  } as unknown as BotStoreState;
  const PARENTS: Record<string, string> = {
    'main-branch': 'builder-main', 'main-branch-2': 'main-branch',
    'task-branch': 'review-session', 'task-branch-2': 'task-branch',
    'ordinary-branch': 'ordinary', loop: 'loop',
  };
  const parentOf = (nodeId: string) => PARENTS[nodeId];

  it('knows a Bot’s main chat and a task’s session', () => {
    expect(botDestinationIn(store, 'builder-main', parentOf)).toEqual({ kind: 'main', botId: 'builder' });
    expect(botDestinationIn(store, 'review-session', parentOf)).toEqual({ kind: 'task', botId: 'reviewer', task: TASK });
  });

  it('knows a branch by the conversation it hangs under, however deep: its Bot is that conversation’s', () => {
    for (const nodeId of ['main-branch', 'main-branch-2']) {
      expect(botDestinationIn(store, nodeId, parentOf)).toEqual({ kind: 'branch', botId: 'builder', nodeId });
    }
    for (const nodeId of ['task-branch', 'task-branch-2']) {
      expect(botDestinationIn(store, nodeId, parentOf)).toEqual({ kind: 'branch', botId: 'reviewer', nodeId });
    }
  });

  it('opens the task for a conversation its row lists that hangs under no Bot conversation here', () => {
    expect(botDestinationIn(store, 'linked-in-pages', parentOf)).toEqual({ kind: 'task', botId: 'reviewer', task: TASK });
    expect(botDestinationIn(store, 'linked-in-pages')).toEqual({ kind: 'task', botId: 'reviewer', task: TASK });
  });

  it('is no Bot’s: an ordinary conversation, its branch, one that names itself as its parent', () => {
    for (const nodeId of ['ordinary', 'ordinary-branch', 'loop']) expect(botDestinationIn(store, nodeId, parentOf)).toBeNull();
    expect(botDestinationIn(store, 'main-branch')).toBeNull();
  });
});
