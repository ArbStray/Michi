import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CommandRunStreamEvent, CommandRunSummary } from 'michi-shared';
import { CommandRunLink, clearCommandRun, listCommandRuns, startCommandRun, stopCommandRun } from './commandRuns';
import { TerminalLink } from './terminals';

const mocks = vi.hoisted(() => ({ fetchStream: vi.fn(), backendFetch: vi.fn() }));
vi.mock('./streamTransport', () => ({ fetchStream: mocks.fetchStream }));
vi.mock('./backendRequest', () => ({ backendFetch: mocks.backendFetch }));

const run: CommandRunSummary = {
  runId: 'run-0123456789abcdef', command: 'pwd', cwd: '/tmp', instance: 'one', state: 'running', startedAt: 100, droppedChars: 0,
};
function stream(signal?: AbortSignal | null) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (value) => { controller = value; } });
  signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')));
  return {
    response: new Response(body),
    push: (event: CommandRunStreamEvent) => controller.enqueue(new TextEncoder().encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)),
    end: () => controller.close(),
  };
}
const handlers = () => ({ onEvent: vi.fn(), onStatus: vi.fn(), onEnd: vi.fn() });
const flush = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });

describe('command run requests', () => {
  it('uses backendFetch for the connection, client identity and request bodies', async () => {
    mocks.backendFetch.mockImplementation(async () => new Response(JSON.stringify(run)));
    await startCommandRun('remote', { runId: run.runId, command: 'pwd', cwd: '/tmp', clientId: 'window' });
    await stopCommandRun('remote', run.runId, 'window');
    await clearCommandRun('remote', run.runId, 'window');
    const calls = mocks.backendFetch.mock.calls as [string, RequestInit][];
    expect(calls[0][0]).toContain('/backend-connections/remote/proxy/command-runs');
    expect(JSON.parse(calls[0][1].body as string)).toEqual({ runId: run.runId, command: 'pwd', cwd: '/tmp', clientId: 'window' });
    expect(JSON.parse(calls[1][1].body as string)).toEqual({ clientId: 'window' });
    expect(calls[2][0]).toContain(`${run.runId}?clientId=window`);
    expect(calls[2][1].method).toBe('DELETE');
    expect(calls.every(([, init]) => init.credentials === undefined)).toBe(true);
  });
  it('handles an old backend and preserves a denied/limited start message', async () => {
    mocks.backendFetch.mockResolvedValueOnce(new Response('{}', { status: 404 }));
    expect(await listCommandRuns('local')).toEqual({ available: false, runs: [], message: 'Update Michi on this machine to run commands here.' });
    mocks.backendFetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Too many commands', code: 'command_run_limit' }), { status: 429 }));
    await expect(startCommandRun('local', { ...run, clientId: 'window' })).rejects.toMatchObject({ status: 429, code: 'command_run_limit', message: 'Too many commands' });
  });
});

describe('the shared reconnecting stream', () => {
  it('resumes a command by sequence and instance, then accepts a new instance reset', async () => {
    vi.useFakeTimers();
    const streams: ReturnType<typeof stream>[] = [];
    mocks.fetchStream.mockImplementation(async (_url: string, init: RequestInit) => {
      const current = stream(init.signal); streams.push(current); return current.response;
    });
    const h = handlers();
    const link = new CommandRunLink('local', run.runId, 'window', h);
    link.start(); await flush();
    streams[0].push({ type: 'reset', seq: 3, data: 'one', run });
    streams[0].push({ type: 'data', seq: 4, data: '!' });
    await flush(); streams[0].end(); await flush();
    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.fetchStream.mock.calls[1][0]).toContain('after=4&clientId=window&instance=one');
    streams[1].push({ type: 'reset', seq: 0, data: '', run: { ...run, instance: 'two' } });
    streams[1].push({ type: 'end', seq: 0, run: { ...run, instance: 'two', state: 'stopped', endedAt: 200 } });
    await flush();
    expect(h.onEvent).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'end', run: expect.objectContaining({ state: 'stopped' }) }));
    link.dispose();
  });
  it('backs off to five seconds and stalls/reconnects a silent terminal through the same helper', async () => {
    vi.useFakeTimers();
    mocks.fetchStream.mockRejectedValue(new TypeError('offline'));
    const h = handlers();
    const command = new CommandRunLink('local', run.runId, 'window', h);
    command.start(); await flush();
    for (const delay of [500, 1000, 2000, 4000, 5000]) {
      const calls = mocks.fetchStream.mock.calls.length;
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(mocks.fetchStream).toHaveBeenCalledTimes(calls);
      await vi.advanceTimersByTimeAsync(1);
      expect(mocks.fetchStream).toHaveBeenCalledTimes(calls + 1);
    }
    command.dispose();
    mocks.fetchStream.mockReset().mockImplementation(async (_url: string, init: RequestInit) => stream(init.signal).response);
    const terminal = new TerminalLink('local', 'terminal', 'window', handlers());
    terminal.start(); await flush();
    expect(terminal.connected).toBe(true);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(terminal.connected).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.fetchStream).toHaveBeenCalledTimes(2);
    terminal.dispose();
  });
  it.each([400, 403, 404])('does not retry a terminal stream refusal (%s)', async (status) => {
    vi.useFakeTimers();
    mocks.fetchStream.mockResolvedValue(new Response(JSON.stringify({ error: 'Unavailable', code: 'command_run_not_found' }), { status }));
    const h = handlers();
    const link = new CommandRunLink('local', run.runId, 'window', h);
    link.start(); await flush();
    expect(h.onEnd).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.fetchStream).toHaveBeenCalledOnce();
    link.dispose();
  });
  it('ignores a response whose viewer was disposed while headers were pending', async () => {
    let resolve!: (value: Response) => void;
    mocks.fetchStream.mockReturnValue(new Promise<Response>((done) => { resolve = done; }));
    const h = handlers();
    const link = new CommandRunLink('local', run.runId, 'window', h);
    link.start(); link.dispose(); resolve(new Response('')); await flush();
    expect(h.onStatus).not.toHaveBeenCalledWith('open');
    expect(h.onEvent).not.toHaveBeenCalled();
  });
});
