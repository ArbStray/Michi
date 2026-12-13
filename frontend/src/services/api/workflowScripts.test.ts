import { afterEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn<(url: string) => Promise<Response>>());
vi.mock('./backendRequest', () => ({ backendFetch: (url: string) => fetchMock(url) }));

import { listWorkflowTemplates } from './workflowScripts';

const SHA = 'a'.repeat(64);
const answer = (templates: unknown[]) => fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ templates }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

afterEach(() => fetchMock.mockReset());

describe('listWorkflowTemplates', () => {
  it('keeps the shape and last ended run the backend lists, and drops what is malformed', async () => {
    answer([{
      name: 'review-loop', source: 'builtin', relPath: 'review-loop.js', sha256: SHA, bytes: 10, trusted: false,
      shape: {
        phases: [{ title: 'Draft', detail: 'Drafts it', agents: ['author'] }, { title: 'Decide' }, { agents: ['x'] }],
        roles: { author: { runtime: 'claude', writes: true, model: 'ignored' }, reviewer: { writes: 'yes' } },
        uses: ['loop', 'gate', 'teleport'],
        limits: { tokens: 3_000_000, wallMin: -1, agents: 20 },
        args: ['task', 3],
      },
      lastRun: {
        runId: 'wr_1', workspaceId: 'ws', nodeId: 'n-1', status: 'completed', startedAt: 1, endedAt: 2,
        phases: [{ title: 'Draft', status: 'completed', agents: 1 }, { title: 'Review', status: 'running', agents: 2 }],
      },
    }, {
      name: 'fanout-review', source: 'builtin', relPath: 'fanout-review.js', sha256: SHA, bytes: 10, trusted: false,
      shape: { roles: {} },
      lastRun: { runId: 'wr_2', status: 'running', startedAt: 1, endedAt: 2, phases: [] },
    }]);
    const [loop, fanout] = (await listWorkflowTemplates('local', null))!;
    expect(loop.shape).toEqual({
      phases: [{ title: 'Draft', detail: 'Drafts it', agents: ['author'] }, { title: 'Decide', agents: [] }],
      roles: { author: { runtime: 'claude', writes: true }, reviewer: {} },
      uses: ['loop', 'gate'],
      limits: { tokens: 3_000_000, agents: 20 },
      args: ['task'],
    });
    expect(loop.lastRun).toEqual({ runId: 'wr_1', workspaceId: 'ws', nodeId: 'n-1', status: 'completed', startedAt: 1, endedAt: 2, phases: [{ title: 'Draft', status: 'completed', agents: 1 }] });
    // A shape without steps and a run still going are left out, not drawn wrong.
    expect(fanout.shape).toBeUndefined();
    expect(fanout.lastRun).toBeUndefined();
  });
});
