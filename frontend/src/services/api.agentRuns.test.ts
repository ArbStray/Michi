import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunDtoV1 } from 'michi-shared';
import { AgentRunCompletionMode, AgentRunInvocationMode, AgentRunStatus } from 'michi-shared';
import {
  backendApiBase, indexBackendProjects, setActiveBackendConnectionId,
} from '../config/backendConnections';
import {
  listAgentRuns, getAgentRunDetail, getAgentRunEvents,
  cancelAgentRun, subscribeAgentRuns,
} from './api';

const hash = 'a'.repeat(64);
const effective = { version: 1 as const, name: 'Worker', description: 'Does work.', instructions: 'Do work.', runtimeProfile: { version: 1 as const, runtimeId: 'pi' }, fallbackChain: [], capabilitySnapshot: { version: 1 as const, entries: [] }, permissionPolicy: { version: 1 as const, preset: 'research' as const, categories: {}, maxDelegationDepth: 0, maxConcurrentRuns: 1, maxWallTimeMs: 60_000, maxAttempts: 1 }, contextPolicy: { version: 1 as const, includeWorkspaceInstructions: true, allowMessageContext: true, allowFileContext: false, allowArtifactContext: false, maxEstimatedChars: 10_000 } };
const run = (workspaceId = 'remote-ws'): AgentRunDtoV1 => ({ version: 1, id: 'same-run', ownerUserId: 'owner', workspaceId, definitionId: null, definitionRevision: null, effectiveDefinition: effective, invocationMode: AgentRunInvocationMode.Delegated, completionMode: AgentRunCompletionMode.Notify, parentRunId: null, parentAttemptId: null, parentNodeId: 'remote-node', parentTurnId: 'turn-1', parentMessageId: 'message-1', parentToolCallId: null, task: 'Task', contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 }, expectedResult: null, executionEnvironment: { version: 1, kind: 'shared_workspace', cwd: '/tmp', sourceWorkspaceId: workspaceId, snapshotHash: hash, createdAt: 1 }, status: AgentRunStatus.Running, waitingReason: null, activeAttemptId: 'attempt-1', resultBundle: null, latestEventSeq: -1, createdAt: 1, startedAt: 1, completedAt: null, archivedAt: null, expiresAt: null });
const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });

describe('Agent REST/SSE multi-Backend routing', () => {
  beforeEach(() => {
    indexBackendProjects([
      { id: 'remote-ws', backendConnectionId: 'remote-a', chatIds: ['remote-node'] },
      { id: 'other-ws', backendConnectionId: 'remote-b', chatIds: ['other-node'] },
    ]);
    setActiveBackendConnectionId('local');
    vi.restoreAllMocks();
  });

  it('routes Workspace list/get/cancel through the owning proxy', async () => {
    const calls: Array<{ url: string; method: string }> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input); calls.push({ url, method: init?.method ?? 'GET' });
      if (url.includes('/agent-runs?')) return json({ runs: [run()] });
      if (url.endsWith('/cancel')) return new Response(null, { status: 204 });
      return json({ run: run() });
    }));
    const listed = await listAgentRuns({ version: 1, workspaceId: 'remote-ws' });
    const identity = { backendConnectionId: 'remote-a', id: 'same-run' };
    await getAgentRunDetail(identity);
    await cancelAgentRun({ identity, workspaceId: 'remote-ws', parentNodeId: 'remote-node' }, { version: 1, expectedAttemptId: 'attempt-1', reason: null });
    expect(listed[0].backendConnectionId).toBe('remote-a');
    expect(calls.every((call) => call.url.startsWith(backendApiBase('remote-a')))).toBe(true);
  });

  it('asks for the Runs changed since an earlier list, by the time that list carried', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return json(urls.length === 1 ? { runs: [run()], listedAt: 77 } : { runs: [] });
    }));
    const { listedAt } = await listAgentRuns({ version: 1, workspaceId: 'remote-ws' });
    expect(listedAt).toBe(77);
    // An older backend answers without a time.
    expect((await listAgentRuns({ version: 1, workspaceId: 'remote-ws', changedSince: listedAt, lean: true })).listedAt).toBeUndefined();
    const params = urls.map((url) => new URL(url, 'http://localhost').searchParams);
    expect(params.map((param) => [param.get('changedSince'), param.get('lean')])).toEqual([[null, null], ['77', '1']]);
  });

  it('surfaces a failed request\'s message and status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'not_found' }, { status: 404 })));
    await expect(getAgentRunDetail({ backendConnectionId: 'remote-a', id: 'same-run' })).rejects.toMatchObject({ message: 'not_found', status: 404 });
  });

  it('validates Attempt and Interaction records in Run detail responses, and keeps the policy rule the Run came from', async () => {
    const attempt = { version: 1, id: 'attempt-1', runId: 'same-run', attemptIndex: 0, profileIndex: 0, runtimeProfile: effective.runtimeProfile, status: 'running', publicSessionId: 'session-1', recoveryEnvelope: null, startedAt: 1, checkpointAt: null, completedAt: null, error: null };
    const interaction = { version: 1, id: 'interaction-1', runId: 'same-run', attemptId: 'attempt-1', kind: 'user_input', status: 'pending', request: { prompt: 'Choose' }, response: null, createdAt: 1, resolvedAt: null };
    const delegation = { version: 1, scope: 'workspace', scopeId: 'remote-ws', revision: 1, taskClass: 'simple_research', profileName: 'codex-quick', profile: { runtimeId: 'codex' }, access: 'read' };
    vi.stubGlobal('fetch', vi.fn(async () => json({ run: run(), attempts: [attempt], events: [], interactions: [interaction], delegation })));
    const detail = await getAgentRunDetail({ backendConnectionId: 'remote-a', id: 'same-run' });
    expect(detail.value.attempts).toEqual([attempt]);
    expect(detail.value.interactions).toEqual([interaction]);
    expect(detail.value.delegation).toEqual({ taskClass: 'simple_research', profileName: 'codex-quick' });

    vi.stubGlobal('fetch', vi.fn(async () => json({ run: run(), attempts: [{ ...attempt, publicSessionId: '' }], events: [], interactions: [] })));
    await expect(getAgentRunDetail({ backendConnectionId: 'remote-a', id: 'same-run' })).rejects.toThrow(/publicSessionId/);
  });

  it('parses ordered SSE, reports wrong versions, and unsubscribe never posts cancel', async () => {
    const event = { version: 1, runId: 'same-run', seq: 0, attemptId: 'attempt-1', type: 'assistant', payload: { text: 'done' }, createdAt: 2 };
    const frames = [
      `event: agent_run_event\ndata: ${JSON.stringify({ version: 1, event: 'agent_run_event', runId: 'same-run', seq: 0, eventData: event, gapAfterSeq: null, emittedAt: 3 })}\n\n`,
      `event: agent_run_event\ndata: ${JSON.stringify({ version: 2 })}\n\n`,
    ].join('');
    const calls: Array<{ url: string; method: string }> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method ?? 'GET' });
      return new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(frames)); controller.close(); } }), { status: 200 });
    }));
    const envelopes: number[] = [];
    const malformed: Error[] = [];
    await new Promise<void>((resolve) => {
      subscribeAgentRuns('remote-ws', { cursors: { 'same-run': -1 }, onEnvelope: (envelope) => { if (envelope.seq !== null) envelopes.push(envelope.seq); }, onMalformed: (error) => malformed.push(error), onDisconnect: () => resolve() });
    });
    const unsubscribe = subscribeAgentRuns('remote-ws', { onEnvelope: () => {} });
    unsubscribe();
    expect(envelopes).toEqual([0]);
    expect(malformed).toHaveLength(1);
    expect(calls[0].url.startsWith(backendApiBase('remote-a'))).toBe(true);
    expect(calls.some((call) => call.method === 'POST' && call.url.endsWith('/cancel'))).toBe(false);
  });

  it('paginates authoritative event replay until the Run feed is complete', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input); calls.push(url);
      const after = Number(new URL(url).searchParams.get('afterSeq'));
      const start = after + 1; const count = after < 0 ? 1000 : 1;
      return json({ events: Array.from({ length: count }, (_, offset) => ({ version: 1, runId: 'same-run', seq: start + offset, attemptId: null, type: 'assistant', payload: { text: String(start + offset) }, createdAt: start + offset + 1 })) });
    }));
    const events = await getAgentRunEvents({ backendConnectionId: 'remote-a', id: 'same-run' });
    expect(events).toHaveLength(1001);
    expect(calls.map((url) => new URL(url).searchParams.get('afterSeq'))).toEqual(['-1', '999']);
  });
});
