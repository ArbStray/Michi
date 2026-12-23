/**
 * ChatProvider end to end: a workspace_structure_changed frame from the
 * background feed re-reads the workspace it names and merges the result into
 * the store, without moving focus, switching the tree or writing it back.
 */
import React from 'react';
import { vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => {
  const raw = (trees: Array<[string, string]>, name = 'Workspace') => ({
    workspace: { id: 'ws-1', name, created_at: 1, updated_at: 1, settings: null, active_tree_id: 't1', deleted_at: null, archived_at: null },
    trees: trees.map(([id, root], index) => ({ id, workspace_id: 'ws-1', root_node_id: root, last_active_at: 10 - index, created_at: 1 })),
    nodes: trees.map(([id, root], index) => ({
      id: root, workspace_id: 'ws-1', tree_id: id, kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0,
      created_at: index + 1, message_count: 0,
    })),
    edges: [], messages: [], contexts: [],
  });
  return {
    raw,
    fetchAllWorkspacesMeta: vi.fn(async (..._args: unknown[]): Promise<unknown[]> => [raw([['t1', 'n1']])]),
    subscribeBackground: vi.fn((..._args: unknown[]) => () => {}),
    fetchWorkspaceStructure: vi.fn(),
    applyWorkspaceCommands: vi.fn(async (..._args: unknown[]) => {}),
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
  subscribeBackground: api.subscribeBackground,
  fetchPersistenceCapabilities: () => Promise.resolve({
    protocolVersion: 2, authoritativeTurnPersistence: true, durableNodePrerequisite: true,
    explicitCommands: true, backgroundWorkspaceSync: false, legacySyncAccepted: true,
  }),
  fetchAllWorkspacesMeta: api.fetchAllWorkspacesMeta,
  fetchTreeMessages: () => Promise.resolve([]),
  fetchTreeMessagePage: () => Promise.resolve({ messages: [] }),
  listBackendConnections: () => Promise.resolve([]),
  applyWorkspaceCommands: api.applyWorkspaceCommands,
  fetchWorkspaceStructure: api.fetchWorkspaceStructure,
  takeHydrationStructureCursor: () => ({ epoch: 'e1', seq: 0 }),
}));


import { ChatProvider, useChatPanes, useChatStore } from './chatStore';
import { isStructureComplete, resetStructureCompletenessForTests } from './structureCompleteness';
import { activeProjectKey, LEGACY_STATE_KEY } from './workspacePersistence';
import { WINDOW_ID } from '../config/windowIdentity';
import { PrefsProvider } from './prefs';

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

describe('ChatProvider and the structure feed', () => {
  beforeEach(() => {
    localStorage.clear();
    api.subscribeBackground.mockClear();
    api.fetchWorkspaceStructure.mockReset();
    api.applyWorkspaceCommands.mockClear();
    api.fetchAllWorkspacesMeta.mockReset().mockResolvedValue([api.raw([['t1', 'n1']])]);
    sessionStorage.clear();
    resetStructureCompletenessForTests();
  });

  it('merges a thread another window made, leaving the active tree and focus', async () => {
    const { result } = renderHook(() => useChatStore(), { wrapper });
    await waitFor(() => expect(result.current.activeProject?.id).toBe('ws-1'));
    await waitFor(() => expect(api.subscribeBackground).toHaveBeenCalled());
    const options = api.subscribeBackground.mock.calls.at(-1)![1] as {
      onWorkspaceStructureChanged: (event: unknown) => void;
    };
    const focusedBefore = result.current.focusedNodeId;

    api.fetchWorkspaceStructure.mockResolvedValue(api.raw([['t1', 'n1'], ['t2', 'n2']], 'Renamed elsewhere'));
    act(() => {
      options.onWorkspaceStructureChanged({ epoch: 'e1', seq: 0, changes: [] });
      options.onWorkspaceStructureChanged({
        epoch: 'e1', seq: 1,
        changes: [
          { entity: 'tree', op: 'created', workspaceId: 'ws-1', treeId: 't2', originWindowId: 'another-window' },
          { entity: 'workspace', op: 'renamed', workspaceId: 'ws-1', originWindowId: 'another-window' },
        ],
      });
    });

    await waitFor(() => expect(result.current.activeProject?.trees.map((tree) => tree.id)).toEqual(['t1', 't2']));
    expect(api.fetchWorkspaceStructure).toHaveBeenCalledWith('ws-1', undefined, []);
    expect(result.current.activeProject?.name).toBe('Renamed elsewhere');
    expect(result.current.activeProject?.activeTreeId).toBe('t1');
    expect(result.current.activeProject?.chatIds).toEqual(['n1', 'n2']);
    expect(result.current.focusedNodeId).toBe(focusedBefore);

    // What came from the backend is not written back to it.
    await new Promise((resolve) => setTimeout(resolve, 2_300));
    expect(api.applyWorkspaceCommands).not.toHaveBeenCalled();
  });

  it('paints the first screen, then reads the rest: older threads arrive, a pane on one stays, nothing is written back', async () => {
    // The window, last on ws-1, left a pane open on a thread from an old tree.
    localStorage.setItem(activeProjectKey(LEGACY_STATE_KEY, WINDOW_ID), 'ws-1');
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'ws-1::t1': ['n1', 'n-old'] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'ws-1::t1': 'n-old' }));
    let releaseFull: () => void = () => {};
    const fullRead = new Promise<void>((resolve) => { releaseFull = resolve; });
    api.fetchAllWorkspacesMeta.mockImplementation(async (...args: unknown[]) => {
      const options = args[2] as { firstScreen?: { nodeIds: string[] } } | undefined;
      if (options?.firstScreen) return [{ ...api.raw([['t1', 'n1']]), firstScreen: true }];
      await fullRead;
      return [api.raw([['t1', 'n1'], ['t-mid', 'n-mid'], ['t-old', 'n-old']])];
    });
    const { result } = renderHook(() => ({ store: useChatStore(), panes: useChatPanes() }), { wrapper });
    await waitFor(() => expect(result.current.store.activeProject?.id).toBe('ws-1'));
    const [connectionId, , firstOptions] = api.fetchAllWorkspacesMeta.mock.calls[0];
    expect(connectionId).toBe('local');
    expect(firstOptions).toEqual({ firstScreen: { nodeIds: expect.arrayContaining(['n1', 'n-old']) } });
    // First paint: the first screen only, flagged as such; the pane stays open.
    expect(result.current.store.activeProject?.trees.map((tree) => tree.id)).toEqual(['t1']);
    expect(isStructureComplete('local')).toBe(false);
    expect(result.current.panes.openPanes).toEqual(['n1', 'n-old']);

    await waitFor(() => expect(api.fetchAllWorkspacesMeta).toHaveBeenCalledTimes(2));
    expect(api.fetchAllWorkspacesMeta.mock.calls[1]).toEqual(['local']);
    act(() => releaseFull());
    await waitFor(() => expect(result.current.store.activeProject?.trees.map((tree) => tree.id)).toEqual(['t1', 't-mid', 't-old']));
    expect(isStructureComplete('local')).toBe(true);
    expect(result.current.store.activeProject?.chatIds).toEqual(['n1', 'n-mid', 'n-old']);
    expect(result.current.store.activeProject?.activeTreeId).toBe('t1');
    expect(result.current.panes.openPanes).toEqual(['n1', 'n-old']);

    // What came from the backend is not written back to it.
    await new Promise((resolve) => setTimeout(resolve, 2_300));
    expect(api.applyWorkspaceCommands).not.toHaveBeenCalled();
  });

  it('opens a thread asked for before the rest was read, once it is', async () => {
    localStorage.setItem(activeProjectKey(LEGACY_STATE_KEY, WINDOW_ID), 'ws-1');
    let releaseFull: () => void = () => {};
    const fullRead = new Promise<void>((resolve) => { releaseFull = resolve; });
    api.fetchAllWorkspacesMeta.mockImplementation(async (...args: unknown[]) => {
      if ((args[2] as { firstScreen?: unknown } | undefined)?.firstScreen) return [{ ...api.raw([['t1', 'n1']]), firstScreen: true }];
      await fullRead;
      return [api.raw([['t1', 'n1'], ['t-old', 'n-old']])];
    });
    const { result } = renderHook(() => ({ store: useChatStore(), panes: useChatPanes() }), { wrapper });
    await waitFor(() => expect(result.current.store.activeProject?.id).toBe('ws-1'));
    // A notification or link for a thread the first screen left out: taken, not dropped.
    let taken = false;
    act(() => { taken = result.current.store.revealNode('n-old'); });
    expect(taken).toBe(true);
    expect(result.current.store.activeProject?.activeTreeId).toBe('t1');
    act(() => releaseFull());
    await waitFor(() => expect(result.current.store.activeProject?.activeTreeId).toBe('t-old'));
    expect(result.current.panes.openPanes).toEqual(['n-old']);
    // Whole now: a thread the store lacks is gone.
    act(() => { taken = result.current.store.revealNode('n-never'); });
    expect(taken).toBe(false);
  });
});
