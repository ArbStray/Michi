/**
 * Blank branches through ChatProvider: a branch with nothing in it is in no
 * list until something is, closing its pane discards it (a burst of closes in
 * one call) with no ⌘Z to bring it back, and a branch of one hangs where it
 * does.
 */
import React, { useCallback } from 'react';
import { vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => {
  const node = (id: string, extra: Record<string, unknown>) => ({
    id, workspace_id: 'ws-1', tree_id: 't-1', kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1, ...extra,
  });
  const edge = (target: string) => ({
    id: `e-${target}`, workspace_id: 'ws-1', source_node_id: 'n-root', target_node_id: target, kind: 'branch', anchor_message_id: 'a-root', created_at: 2,
  });
  return {
    discardBlankBranches: vi.fn(async (_workspaceId: string, nodeIds: string[]) => nodeIds),
    workspaces: () => [{
      workspace: { id: 'ws-1', name: 'ws-1', created_at: 1, updated_at: 1, settings: null, active_tree_id: 't-1', deleted_at: null, archived_at: null },
      trees: [{ id: 't-1', workspace_id: 'ws-1', root_node_id: 'n-root', last_active_at: 1, created_at: 1 }],
      nodes: [
        node('n-root', { parent_node_id: null, title: 'Root', message_count: 2 }),
        // Left blank before blank branches were discarded.
        node('n-left', { parent_node_id: 'n-root', title: null, message_count: 0 }),
        node('n-said', { parent_node_id: 'n-root', title: null, message_count: 2 }),
      ],
      edges: [edge('n-left'), edge('n-said')], messages: [], contexts: [],
    }],
  };
});

vi.mock('../services/api', () => ({
  __esModule: true,
  allocateNodeIdsLocal: (() => { let i = 0; return (count = 1) => Array.from({ length: count }, () => `n-test-${++i}`); })(),
  listAgentModes: () => Promise.resolve({ availableModes: [], defaultModeId: null }),
  fetchAgentStatus: () => Promise.resolve(null),
  fetchPrefs: () => Promise.resolve(null),
  savePrefs: () => Promise.resolve(),
  warmCwd: () => Promise.resolve({ ok: true }),
  subscribeChat: vi.fn(() => () => {}),
  subscribeBackground: vi.fn(() => () => {}),
  fetchPersistenceCapabilities: () => Promise.resolve({
    protocolVersion: 2, authoritativeTurnPersistence: true, durableNodePrerequisite: true,
    explicitCommands: true, backgroundWorkspaceSync: false, legacySyncAccepted: true,
  }),
  fetchAllWorkspacesMeta: () => Promise.resolve(api.workspaces()),
  fetchTreeMessages: () => Promise.resolve([]),
  fetchTreeMessagePage: () => Promise.resolve({ messages: [] }),
  listBackendConnections: () => Promise.resolve([]),
  applyWorkspaceCommands: vi.fn(async () => {}),
  discardBlankBranches: api.discardBlankBranches,
  takeHydrationStructureCursor: () => ({ epoch: 'e1', seq: 0 }),
}));

import { ChatProvider, useChatNodesSnapshot, useChatStore, useStructuralSelector } from './chatStore';
import type { ChatNodeState } from './chatTypes';
import { isVisibleConversationNode } from './conversationVisibility';
import { PrefsProvider } from './prefs';
import { collectUndo, resetUndoStackForTests, type UndoEntry } from './undoStack';

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

function wrapper({ children }: { children: React.ReactNode }) {
  return (
    <PrefsProvider>
      <ChatProvider>{children}</ChatProvider>
    </PrefsProvider>
  );
}

function useHarness() {
  const store = useChatStore();
  const nodes = useChatNodesSnapshot();
  // What a list reads: recomputed only when the structure version moves.
  const listed = useStructuralSelector(useCallback((all: Record<string, ChatNodeState>) => (
    Object.keys(all).filter((id) => isVisibleConversationNode(all[id])).sort().join(',')
  ), []));
  return { store, nodes, listed };
}

async function hydrated() {
  const hook = renderHook(() => useHarness(), { wrapper });
  await waitFor(() => expect(hook.result.current.store.activeProject?.id).toBe('ws-1'));
  await waitFor(() => expect(hook.result.current.nodes['n-said']).toBeTruthy());
  return hook.result;
}

type Result = Awaited<ReturnType<typeof hydrated>>;
const workspace = (result: Result) => result.current.store.projects.find((p) => p.id === 'ws-1')!;

async function blankChild(result: Result, parentNodeId = 'n-root') {
  let id = '';
  await act(async () => { id = await result.current.store.createBlankChild(parentNodeId, { anchorMessageId: 'a-root' }); });
  return id;
}

describe('Blank branches', () => {
  beforeEach(() => {
    localStorage.clear();
    resetUndoStackForTests();
    api.discardBlankBranches.mockClear();
  });

  it('are in no list until something is in them', async () => {
    const result = await hydrated();
    expect(result.current.listed).toBe('n-root,n-said');
    const id = await blankChild(result);
    expect(result.current.nodes[id]).toBeTruthy();
    expect(result.current.listed).toBe('n-root,n-said');

    act(() => result.current.store.setComposerDraft(id, { value: 'w', mentions: [] }));

    expect(result.current.listed).toBe([id, 'n-root', 'n-said'].sort().join(','));
  });

  it('go with their panes, a burst of closes in one call, and leave nothing for ⌘Z', async () => {
    const result = await hydrated();
    const ids = [await blankChild(result), await blankChild(result), await blankChild(result)];
    let undo: UndoEntry[] = [];
    act(() => { undo = collectUndo(() => { for (const id of ids) result.current.store.closePane(id); }).entries; });

    await waitFor(() => expect(ids.map((id) => result.current.nodes[id])).toEqual([undefined, undefined, undefined]));
    expect(api.discardBlankBranches.mock.calls).toEqual([['ws-1', ids]]);
    expect(undo).toEqual([]);
    const { chatIds, edges } = workspace(result);
    expect(ids.filter((id) => chatIds.includes(id) || edges.some((edge) => edge.target === id))).toEqual([]);
  });

  it('survive phone budget eviction without an undo entry', async () => {
    const result = await hydrated();
    const id = await blankChild(result);
    let undo: UndoEntry[] = [];
    act(() => { undo = collectUndo(() => result.current.store.closePane(id, 'phone-budget')).entries; });
    await act(async () => { await Promise.resolve(); });
    expect(result.current.nodes[id]).toBeTruthy();
    expect(result.current.store.openPanes).not.toContain(id);
    expect(api.discardBlankBranches).not.toHaveBeenCalled();
    expect(undo).toEqual([]);
  });

  it('with a draft are kept when their pane closes, and ⌘Z reopens them', async () => {
    const result = await hydrated();
    const id = await blankChild(result);
    act(() => result.current.store.setComposerDraft(id, { value: 'later', mentions: [] }));
    let undo: UndoEntry[] = [];
    act(() => { undo = collectUndo(() => result.current.store.closePane(id)).entries; });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    expect(api.discardBlankBranches).not.toHaveBeenCalled();
    expect(result.current.nodes[id]?.composerDraft?.value).toBe('later');
    expect(undo).toHaveLength(1);
  });

  it('have no branches: a branch of one hangs from its parent, at the same message', async () => {
    const result = await hydrated();
    const blank = await blankChild(result);
    let next = '';
    await act(async () => { next = await result.current.store.createBlankChild(blank); });

    expect(result.current.nodes[next]?.parentNodeId).toBe('n-root');
    const { edges } = workspace(result);
    expect(edges.find((edge) => edge.target === next)).toMatchObject({ source: 'n-root', anchorMessageId: 'a-root' });
    expect(edges.some((edge) => edge.source === blank)).toBe(false);
  });
});
