import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { answerPeerApproval, refreshPeerApprovals, resetPeerApprovalsForTest, usePeerApprovals } from './peerApprovals';

// The new threads other machines ask to start (backend routes/peer.ts /peer-approvals), as the Needs you queue reads them.

const APPROVAL = {
  id: 'mac-id:req-1', machineName: 'devbox', fromMachine: 'Mac', fromTitle: 'Release prep', workspaceName: 'michi-dev',
  title: 'Soak test r4', text: 'Run the soak test r4.', runtimeLabel: 'Kiro', permissionLabel: 'Ask', createdAt: 1,
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('peer approvals', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    resetPeerApprovalsForTest();
    fetchMock = vi.fn(async () => json(200, { approvals: [APPROVAL] }));
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => { vi.unstubAllGlobals(); resetPeerApprovalsForTest(); });

  it('keeps each kind, schedule lead and ordered traits, and tolerates older or malformed optional fields', async () => {
    const approvals = [
      { ...APPROVAL, kind: 'agent_run', traits: ['Writes in its own worktree', 'Kiro'] },
      { ...APPROVAL, id: 'job', kind: 'scheduled_job', lead: 'Every day at 9:00', traits: ['Trust', 'Notify'] },
      { ...APPROVAL, id: 'old' },
      { ...APPROVAL, id: 'invalid', kind: 'unknown', lead: 9, traits: 'Trust' },
    ];
    fetchMock.mockImplementation(async () => json(200, { approvals }));
    const { result } = renderHook(() => usePeerApprovals(['local']));
    await waitFor(() => expect(result.current).toHaveLength(4));
    expect(result.current[0].approval).toMatchObject({ kind: 'agent_run', traits: ['Writes in its own worktree', 'Kiro'] });
    expect(result.current[1].approval).toMatchObject({ kind: 'scheduled_job', lead: 'Every day at 9:00', traits: ['Trust', 'Notify'] });
    for (const wait of result.current.slice(2)) {
      expect(wait.approval.kind).toBeUndefined();
      expect(wait.approval.lead).toBeUndefined();
      expect(wait.approval.traits).toBeUndefined();
    }
  });

  it('reads each backend the window shows, and answers one there: it leaves the queue at once', async () => {
    const { result } = renderHook(() => usePeerApprovals(['local']));
    await waitFor(() => expect(result.current.map((wait) => wait.approval.title)).toEqual(['Soak test r4']));
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/peer-approvals$/);
    fetchMock.mockImplementation(async (url: unknown) => (String(url).endsWith('/decision') ? json(200, { state: 'declined' }) : json(200, { approvals: [] })));
    await act(async () => { await answerPeerApproval(result.current[0], 'deny'); });
    const decision = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/decision'))!;
    expect(String(decision[0])).toMatch(/\/api\/peer-approvals\/mac-id%3Areq-1\/decision$/);
    expect(JSON.parse(String((decision[1] as RequestInit).body))).toEqual({ decision: 'deny' });
    expect(result.current).toEqual([]);
  });

  it('an older backend without the route has none, and a failed read keeps what was there', async () => {
    await refreshPeerApprovals('local');
    const { result } = renderHook(() => usePeerApprovals(['local']));
    expect(result.current).toHaveLength(1);
    fetchMock.mockImplementation(async () => json(500, { error: 'boom' }));
    await act(async () => { await refreshPeerApprovals('local'); });
    expect(result.current).toHaveLength(1);
    fetchMock.mockImplementation(async () => json(404, { error: 'Not found' }));
    await act(async () => { await refreshPeerApprovals('local'); });
    expect(result.current).toEqual([]);
  });

  it('an answer the backend took already (409) or lost (404) still leaves the queue; any other failure says so', async () => {
    await refreshPeerApprovals('local');
    const { result } = renderHook(() => usePeerApprovals(['local']));
    fetchMock.mockImplementation(async () => json(503, { error: 'busy' }));
    await expect(answerPeerApproval(result.current[0], 'allow')).rejects.toThrow(/not recorded/);
    expect(result.current).toHaveLength(1);
    fetchMock.mockImplementation(async (url: unknown) => (String(url).endsWith('/decision') ? json(409, { state: 'started' }) : json(200, { approvals: [] })));
    await act(async () => { await answerPeerApproval(result.current[0], 'allow'); });
    expect(result.current).toEqual([]);
  });
});
