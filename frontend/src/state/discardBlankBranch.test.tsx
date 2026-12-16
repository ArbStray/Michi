import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatNodeState } from './chatTypes';

const mocks = vi.hoisted(() => ({ discard: vi.fn() }));
vi.mock('../services/api', () => ({ discardBlankBranches: mocks.discard }));
import { useDiscardBlankBranch } from './discardBlankBranch';

const node = (nodeId: string, extra: Partial<ChatNodeState> = {}) => ({
  nodeId, projectId: 'ws', kind: 'chat', chatId: null, parentNodeId: 'root', status: 'idle', messages: [], followUps: [], ...extra,
}) as ChatNodeState;

function setup(nodes: ChatNodeState[], run?: (projectId: string, mutation: () => Promise<void>) => Promise<void>) {
  const nodesRef = { current: Object.fromEntries(nodes.map((n) => [n.nodeId, n])) as Record<string, ChatNodeState> };
  const commandsInFlightRef = { current: new Set<string>() };
  const sending = new Set<string>();
  const dropPurgedNodes = vi.fn();
  const prunePaneIds = vi.fn();
  const runWorkspaceMutation = vi.fn(run ?? (async (_projectId: string, mutation: () => Promise<void>) => mutation()));
  const { result } = renderHook(() => useDiscardBlankBranch({
    nodesRef, commandsInFlightRef, sendUnderway: (id) => sending.has(id), runWorkspaceMutation, dropPurgedNodes, prunePaneIds,
  }));
  return { discard: result.current, nodesRef, commandsInFlightRef, sending, dropPurgedNodes, prunePaneIds, runWorkspaceMutation };
}

describe('useDiscardBlankBranch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // The backend keeps "b": something reached it there.
    mocks.discard.mockImplementation(async (_workspaceId: string, ids: string[]) => ids.filter((id) => id !== 'b'));
  });

  it('discards a burst of closes in one mutation per workspace, and drops what the backend discarded', async () => {
    const h = setup([node('a'), node('b'), node('c', { projectId: 'ws-2' })]);
    h.discard('a');
    h.discard('b');
    h.discard('c');
    h.discard('a');
    await waitFor(() => expect(h.commandsInFlightRef.current.size).toBe(0));
    expect(h.runWorkspaceMutation.mock.calls.map(([projectId]) => projectId)).toEqual(['ws', 'ws-2']);
    expect(mocks.discard.mock.calls).toEqual([['ws', ['a', 'b']], ['ws-2', ['c']]]);
    expect(h.dropPurgedNodes.mock.calls).toEqual([[new Set(['a'])], [new Set(['c'])]]);
    expect(h.prunePaneIds.mock.calls).toEqual([[new Set(['a'])], [new Set(['c'])]]);
  });

  it('leaves a branch with something in it, a send underway, a root and one in Trash', async () => {
    const h = setup([
      node('drafted', { composerDraft: { value: 'w', mentions: [] } }), node('sending'), node('root', { parentNodeId: undefined }),
      node('trashed', { deletedAt: 5 }), node('a'), node('d'),
    ], async (_projectId, mutation) => {
      // Reached while the writes ahead landed.
      h.nodesRef.current = { ...h.nodesRef.current, a: node('a', { messages: [{ id: 'u', role: 'user', text: 'hi', toolCalls: [] }] }) };
      h.sending.add('d');
      await mutation();
    });
    h.sending.add('sending');
    for (const id of ['drafted', 'sending', 'root', 'trashed', 'missing']) h.discard(id);
    expect(h.commandsInFlightRef.current.size).toBe(0);
    h.discard('a');
    h.discard('d');
    await waitFor(() => expect(h.commandsInFlightRef.current.size).toBe(0));
    expect(h.runWorkspaceMutation).toHaveBeenCalledTimes(1);
    expect(mocks.discard).not.toHaveBeenCalled();
    expect(h.dropPurgedNodes).not.toHaveBeenCalled();
  });

  it('stays quiet when the mutation cannot run, and goes on the next close', async () => {
    const h = setup([node('a')]);
    h.runWorkspaceMutation.mockRejectedValueOnce(new Error('Another workspace operation is in progress'));
    h.discard('a');
    await waitFor(() => expect(h.commandsInFlightRef.current.size).toBe(0));
    expect(mocks.discard).not.toHaveBeenCalled();
    h.discard('a');
    await waitFor(() => expect(h.dropPurgedNodes).toHaveBeenCalledWith(new Set(['a'])));
  });
});
