/** Threads opened a while ago let go of their messages and read them again when opened (conversationRetention.ts), through the real provider. */
import React from 'react';
// @ts-expect-error src has no Node types
import { setFlagsFromString } from 'node:v8';
// @ts-expect-error src has no Node types
import { runInNewContext } from 'node:vm';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/api', () => ({
  __esModule: true,
  notePersonWaiting: vi.fn(async () => new Response(null, { status: 204 })),
  allocateNodeIdsLocal: (count = 1) => Array.from({ length: count }, (_, i) => `n-new-${i}`),
  listAgentModes: () => Promise.resolve({ availableModes: [], defaultModeId: null }),
  fetchAgentStatus: () => Promise.resolve(null),
  fetchPrefs: () => Promise.resolve(null),
  savePrefs: () => Promise.resolve(),
  setChatMode: () => Promise.resolve('fake-chat'),
  warmCwd: () => Promise.resolve({ ok: true }),
  subscribeChat: vi.fn(() => () => {}),
  subscribeBackground: vi.fn(() => () => {}),
  reattachTurnReplay: vi.fn(() => () => {}),
  cancelChatAndObserve: vi.fn(() => () => {}),
  getSavedTurn: vi.fn(async () => null),
  postArtifactWatchPaths: async () => ({ ok: true }),
  fetchAllWorkspacesMeta: vi.fn(),
  fetchWorkspaceStructure: vi.fn(async () => null),
  fetchTreeMessagePage: vi.fn(),
  fetchNodeWorkspace: vi.fn(async () => null),
  listBackendConnections: async () => [],
  ensureSession: vi.fn(() => new Promise(() => {})),
  streamMessage: vi.fn(() => () => {}),
}));

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }),
});

// The history reader (useMessageHistory) reads pages here, not through ../services/api.
vi.mock('../services/api/persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('../services/api/persistence')>(), fetchTreeMessagePage: vi.fn(),
}));

const running = vi.hoisted(() => ({ ids: new Set<string>() }));
vi.mock('./runningWork', () => ({ useRunningWorkNodeIds: () => running.ids }));

import * as api from '../services/api';
import * as persistence from '../services/api/persistence';
import type { StreamHandlers } from '../services/api';
import { dispatchChatStreamEvent } from '../services/chatStreamEvents';
import { ChatProvider, useChatActions, useChatNode, useChatNodeReader, useChatStore } from './chatStore';
import type { ChatNodeState } from './chatTypes';
import { KEPT_TREES, RELEASE_DELAY_MS, useConversationRetention } from './conversationRetention';
import { nodeMessageCount } from './nodeMessageCount';
import { PrefsProvider } from './prefs';
import { LOCAL_TREE_FIRST_PAGE } from './treeMessageRequests';
import { SIDEBAR_PRELOAD_START_MS } from './useSidebarPreload';

/** Thread i: a root and a branch, both answered; the newest message of the root was written at 1000 + i. */
const THREADS = Array.from({ length: KEPT_TREES + 3 }, (_, i) => i);
const root = (i: number) => `n-${i}`;
const branch = (i: number) => `b-${i}`;
const rows = (nodeId: string, at: number) => [
  { id: `${nodeId}-u`, node_id: nodeId, role: 'user', content: `question of ${nodeId}`, seq: 0, created_at: at - 1 },
  { id: `${nodeId}-a`, node_id: nodeId, role: 'assistant', content: `answer of ${nodeId}`, seq: 1, created_at: at },
];
const page = (i: number) => ({
  messages: [...rows(root(i), 1000 + i), ...rows(branch(i), 2000 + i)],
  pages: [root(i), branch(i)].map((nodeId) => ({ nodeId, total: 2, before: null })),
  turns: [root(i), branch(i)].map((nodeId) => ({ node_id: nodeId, turn_id: `t-${nodeId}`, last_seq: 7, status: 'completed' })),
});
const nodeRow = (id: string, i: number, extra: Record<string, unknown> = {}) => ({
  id, tree_id: `tree-${i}`, title: `Title ${id}`, status: 'idle', acp_session_id: 'native', runtime_id: 'claude', message_count: 2,
  last_applied_turn_id: `t-${id}`, last_applied_seq: 7, completion_seq: 1, seen_completion_seq: 1, ...extra,
});
const workspace = (links: Array<[source: string, target: string]> = []) => ({
  workspace: { id: 'ws', name: 'Work', created_at: 1, active_tree_id: 'tree-0' },
  trees: THREADS.map((i) => ({ id: `tree-${i}`, root_node_id: root(i), created_at: 1, last_active_at: 100 - i })),
  nodes: THREADS.flatMap((i) => [nodeRow(root(i), i), nodeRow(branch(i), i, { parent_node_id: root(i) })]),
  edges: [...THREADS.map((i) => ({ id: `e-${i}`, source_node_id: root(i), target_node_id: branch(i), kind: 'branch' })),
    ...links.map(([source, target], i) => ({ id: `l-${i}`, source_node_id: source, target_node_id: target, kind: 'link' }))],
  messages: [],
});

function wrapper({ children }: { children: React.ReactNode }) {
  return <PrefsProvider><ChatProvider>{children}</ChatProvider></PrefsProvider>;
}

/** The background feed's handlers for a node. */
const feed = (nodeId: string): StreamHandlers => vi.mocked(api.subscribeBackground).mock.calls.at(-1)![0](nodeId, nodeId);
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('conversation retention', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    running.ids = new Set();
    localStorage.clear();
    sessionStorage.clear();
    vi.mocked(api.subscribeBackground).mockClear();
    vi.mocked(api.fetchTreeMessagePage).mockReset().mockImplementation(async (_ws, treeId) => page(Number(treeId.slice('tree-'.length))));
  });
  afterEach(() => vi.useRealTimers());

  /** The provider with thread 0 open; `shown` mounts another node's pane beside it. */
  async function mount(links?: Parameters<typeof workspace>[0]) {
    vi.mocked(api.fetchAllWorkspacesMeta).mockResolvedValue([workspace(links)] as never);
    const hook = renderHook(({ shown }: { shown?: string }) => {
      useConversationRetention();
      useChatNode(shown ?? 'none');
      return { store: useChatStore(), actions: useChatActions(), read: useChatNodeReader() };
    }, { wrapper, initialProps: {} as { shown?: string } });
    await advance(50);
    const node = (id: string) => hook.result.current.read(id) as ChatNodeState;
    const open = async (i: number) => {
      act(() => hook.result.current.store.activateTree(`tree-${i}`));
      await advance(20);
    };
    /** Opens threads 1..`count`, then waits past the release. */
    const openOthers = async (count = KEPT_TREES) => {
      for (let i = 1; i <= count; i++) await open(i);
      await advance(RELEASE_DELAY_MS);
    };
    expect(node(root(0)).messages).toHaveLength(2);
    return { ...hook, node, open, openOthers };
  }

  it('lets go of the thread opened longest ago, keeps what it shows closed, and reads it whole when it opens again', async () => {
    const { node, open, openOthers, result } = await mount();
    act(() => {
      result.current.store.setComposerDraft(root(0), { value: 'half written', mentions: [] });
      result.current.store.renameNode(branch(0), 'Renamed');
    });
    await advance(10_000); // the draft is saved
    const before = node(root(0));
    await openOthers(KEPT_TREES - 1);
    expect(node(root(0)).messages).toHaveLength(2); // still among the last few
    await open(KEPT_TREES);
    await advance(RELEASE_DELAY_MS);

    for (const id of [root(0), branch(0)]) expect(node(id)).toMatchObject({ messages: [], messagesLoaded: false, messageCount: 2 });
    for (let i = 1; i <= KEPT_TREES; i++) expect(node(root(i)).messages).toHaveLength(2);
    const released = node(root(0));
    expect(released).toMatchObject({ title: 'Title n-0', releasedLastMessageAt: 1000, composerDraft: { value: 'half written' } });
    for (const key of ['lastAppliedTurnId', 'lastAppliedSeq', 'lastAppliedBackgroundTurnId', 'lastAppliedBackgroundSeq',
      'completionSeq', 'seenCompletionSeq', 'status'] as const) expect(released[key]).toBe(before[key]);
    expect(nodeMessageCount(released)).toBe(2);
    expect(node(branch(0)).title).toBe('Renamed');

    // The sidebar preload, which looks again as threads open, does not read its newest few messages meanwhile.
    vi.mocked(api.fetchTreeMessagePage).mockClear();
    await open(KEPT_TREES - 1);
    await advance(SIDEBAR_PRELOAD_START_MS + 5000);
    expect(vi.mocked(api.fetchTreeMessagePage).mock.calls.filter(([, treeId]) => treeId === 'tree-0')).toEqual([]);

    await open(0);
    expect(vi.mocked(api.fetchTreeMessagePage).mock.calls.filter(([, treeId]) => treeId === 'tree-0')).toHaveLength(1);
    expect(node(root(0)).messages).toEqual(before.messages);
    expect(node(root(0))).toMatchObject({ messagesLoaded: true, lastAppliedTurnId: 't-n-0', lastAppliedSeq: 7, composerDraft: { value: 'half written' } });
    expect(node(branch(0)).messages).toHaveLength(2);
  });

  it.each<[string, (hook: Awaited<ReturnType<typeof mount>>) => void]>([
    ['its branch answers a turn', () => dispatchChatStreamEvent({ event: 'turn_start', data: {
      nodeId: branch(0), turnId: 't2', assistantId: 'a2', seq: 0, userText: 'go', selfInitiated: true } }, feed(branch(0)))],
    ['a message waits in its queue', ({ result }) => result.current.store.queueMessage(root(0),
      { id: 'q', value: 'next', mentions: [], attachments: [], queuedAt: 1 })],
    ['a comment waits for its next send', ({ result }) => { result.current.store.addPendingComment(root(0), 'answer', 'why?'); }],
    ['a send is on its way', ({ result }) => result.current.store.sendMessage(root(0), 'hello')],
    ['its last turn failed', ({ result }) => result.current.actions.dispatch({ type: 'error', nodeId: root(0), assistantId: 'n-0-a', message: 'lost' })],
    ['it has running work', () => { running.ids = new Set([branch(0)]); }],
    ['it holds more than opening it again reads', ({ node, result }) => result.current.actions.dispatch({ type: 'messages-loaded', nodeIds: [root(0)],
      messagesByNode: { [root(0)]: [{ ...node(root(0)).messages[0]!, id: 'paged-in', text: '好'.repeat(LOCAL_TREE_FIRST_PAGE.maxBytes / 3) }, ...node(root(0)).messages] } })],
    ['a pane follows its branch', ({ rerender }) => rerender({ shown: branch(0) })],
  ])('keeps the whole thread while %s', async (_name, hold) => {
    const hook = await mount();
    act(() => hold(hook));
    await hook.openOthers();
    for (const id of [root(0), branch(0)]) expect(hook.node(id).messages.map((message) => message.id)).toEqual(expect.arrayContaining([`${id}-u`, `${id}-a`]));
  });

  it('keeps a thread one of the last few links, and lets it go once that one goes', async () => {
    const { node, open, openOthers } = await mount([[root(KEPT_TREES), branch(0)]]);
    await openOthers();
    expect(node(root(0)).messages).toHaveLength(2);
    // Threads 1..K are the last few without 0; opening 1..K-1 and two more leaves thread K out.
    for (let i = 1; i < KEPT_TREES; i++) await open(i);
    await open(KEPT_TREES + 1);
    await advance(RELEASE_DELAY_MS);
    expect(node(root(0)).messages).toHaveLength(0);
    expect(node(root(KEPT_TREES)).messages).toHaveLength(0);
  });

  it('frees what it lets go, though callbacks of the renders before are still held', async () => {
    const { node, open, openOthers, result } = await mount();
    const message = new WeakRef(node(root(0)).messages[0]!);
    const held = [result.current.store, result.current.actions];
    await openOthers(KEPT_TREES + 1);
    expect(node(root(0)).messages).toEqual([]);
    // React keeps a component's last two renders.
    await open(2);
    await open(3);
    vi.useRealTimers();
    setFlagsFromString('--expose_gc');
    const gc = runInNewContext('gc') as () => void;
    for (let i = 0; i < 5 && message.deref(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      gc();
    }
    expect(message.deref()).toBeUndefined();
    expect(held).toHaveLength(2);
  });

  it('takes late frames of the ended turn, and shows a new turn over the history it reads back', async () => {
    const { node, open, openOthers, result } = await mount();
    await openOthers();
    expect(node(root(0)).messages).toEqual([]);

    // The ended turn's last frame again: the cursor moves, nothing else.
    const late = { nodeId: root(0), turnId: 't-n-0', assistantId: 'n-0-a' };
    act(() => dispatchChatStreamEvent({ event: 'done', data: { ...late, seq: 8, stopReason: 'end_turn', persisted: true } }, feed(root(0))));
    expect(node(root(0))).toMatchObject({ messages: [], messagesLoaded: false, status: 'idle', completionSeq: 1,
      lastAppliedBackgroundTurnId: 't-n-0', lastAppliedBackgroundSeq: 8 });

    // A turn from elsewhere runs in it while it is closed.
    const turn = { nodeId: root(0), turnId: 't2', assistantId: 'a2' };
    act(() => {
      dispatchChatStreamEvent({ event: 'turn_start', data: { ...turn, seq: 0, userText: 'again', selfInitiated: false } }, feed(root(0)));
      dispatchChatStreamEvent({ event: 'chunk', data: { ...turn, seq: 1, text: 'second' } }, feed(root(0)));
    });
    expect(node(root(0)).messages.map((message) => message.id)).toEqual(['u-a2', 'a2']);
    expect(nodeMessageCount(node(root(0)))).toBe(4);

    // Opened while it runs: the older messages come in above the live reply, which keeps its text and cursor.
    vi.mocked(persistence.fetchTreeMessagePage).mockResolvedValue({
      messages: [...rows(root(0), 1000), { id: 'u-a2', node_id: root(0), role: 'user', content: 'again', seq: 2 },
        { id: 'a2', node_id: root(0), role: 'assistant', content: '', seq: 3 }],
      pages: [{ nodeId: root(0), total: 4, before: null }],
    });
    await open(0);
    await act(async () => { await result.current.actions.loadOlderMessages(root(0)); });
    expect(node(root(0)).messages.map((message) => message.id)).toEqual(['n-0-u', 'n-0-a', 'u-a2', 'a2']);
    expect(node(root(0))).toMatchObject({ messagesLoaded: true, status: 'streaming', lastAppliedBackgroundTurnId: 't2', lastAppliedBackgroundSeq: 1 });
    act(() => dispatchChatStreamEvent({ event: 'done', data: { ...turn, seq: 2, stopReason: 'end_turn', persisted: true } }, feed(root(0))));
    expect(node(root(0))).toMatchObject({ status: 'idle', completionSeq: 2 });
    expect(node(root(0)).messages.at(-1)!.blocks).toEqual([expect.objectContaining({ kind: 'answer', rawText: 'second' })]);
  });
});
