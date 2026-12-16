import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommandRunStreamEvent, CommandRunSummary } from 'michi-shared';
import { CommandRunsStore } from './commandRuns';

const api = vi.hoisted(() => {
  class ApiError extends Error {
    constructor(readonly status: number, readonly code: string, message: string) { super(message); }
  }
  return {
    ApiError, list: vi.fn(), start: vi.fn(), stop: vi.fn(), clear: vi.fn(),
    links: [] as { id: string; handlers: { onEvent(event: CommandRunStreamEvent): void; onStatus(status: string): void }; dispose: ReturnType<typeof vi.fn> }[],
  };
});
vi.mock('../services/api/commandRuns', () => ({
  CommandRunApiError: api.ApiError,
  listCommandRuns: api.list, startCommandRun: api.start, stopCommandRun: api.stop, clearCommandRun: api.clear,
  CommandRunLink: class {
    dispose = vi.fn();
    constructor(_connection: string, readonly id: string, _client: string, readonly handlers: typeof api.links[number]['handlers']) { api.links.push(this); }
    start() { this.handlers.onStatus('open'); }
  },
}));
const run = (id: string): CommandRunSummary => ({ runId: id, command: 'pwd', cwd: '/tmp', state: 'running', instance: 'one', startedAt: 100, droppedChars: 0 });
const cleanup: (() => void)[] = [];
beforeEach(() => {
  vi.clearAllMocks(); api.links.length = 0;
  api.list.mockResolvedValue({ available: true, runs: [] });
  api.start.mockImplementation(async (_connection: string, request: { runId: string }) => run(request.runId));
  api.stop.mockResolvedValue(undefined); api.clear.mockResolvedValue(undefined);
});
afterEach(() => { cleanup.splice(0).forEach((off) => off()); });

describe('command run subscriptions', () => {
  it('loads once per connection, subscribes only mounted runs and notifies only their blocks', async () => {
    const store = new CommandRunsStore('local');
    api.list.mockResolvedValue({ available: true, runs: [run('a'), run('b')] });
    cleanup.push(store.subscribeAvailability(vi.fn()), store.subscribeAvailability(vi.fn()));
    await store.refresh();
    expect(api.list).toHaveBeenCalledOnce();
    expect(api.links).toHaveLength(0);
    const first = vi.fn(), second = vi.fn();
    const offA = store.subscribeRun('a', first);
    const offB = store.subscribeRun('b', second);
    cleanup.push(offA, offB);
    first.mockClear(); second.mockClear();
    api.links[0].handlers.onEvent({ type: 'data', seq: 2, data: 'hi' });
    expect(store.getRun('a').output).toBe('hi');
    expect(first).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();
    offA();
    expect(api.links[0].dispose).toHaveBeenCalledOnce();
    // No stopped command: an unmounted viewer only releases its stream.
    expect(api.stop).not.toHaveBeenCalled();
  });
  it('keeps one link for identical mounted blocks and reconnects on remount', async () => {
    const store = new CommandRunsStore('local');
    const off = store.subscribeRun('a', vi.fn());
    const offOther = store.subscribeRun('a', vi.fn());
    await store.start({ runId: 'a', cwd: '/tmp', command: 'pwd' });
    expect(api.links).toHaveLength(1);
    off(); expect(api.links[0].dispose).not.toHaveBeenCalled();
    offOther(); expect(api.links[0].dispose).toHaveBeenCalledOnce();
    cleanup.push(store.subscribeRun('a', vi.fn()));
    expect(api.links).toHaveLength(2);
  });
  it('does not duplicate starts and discards old-instance callbacks after a rerun', async () => {
    const store = new CommandRunsStore('local');
    cleanup.push(store.subscribeRun('a', vi.fn()));
    const request = { runId: 'a', command: 'pwd', cwd: '/tmp' };
    await Promise.all([store.start(request), store.start(request)]);
    expect(api.start).toHaveBeenCalledOnce();
    const old = api.links[0];
    old.handlers.onEvent({ type: 'reset', data: 'old', seq: 3, run: run('a') });
    old.handlers.onEvent({ type: 'end', seq: 3, run: { ...run('a'), state: 'stopped', endedAt: 200 } });
    api.start.mockResolvedValue({ ...run('a'), instance: 'two' });
    await store.start(request);
    expect(store.getRun('a').output).toBe('');
    old.handlers.onEvent({ type: 'data', seq: 7, data: 'late' });
    expect(store.getRun('a').output).toBe('');
    expect(store.getRun('a').run?.instance).toBe('two');
  });
  it('a pending list does not overwrite a newer start or a stream update', async () => {
    let resolve!: (value: unknown) => void;
    api.list.mockReturnValue(new Promise((done) => { resolve = done; }));
    const store = new CommandRunsStore('local');
    const pending = store.refresh();
    cleanup.push(store.subscribeRun('a', vi.fn()));
    await store.start({ runId: 'a', command: 'pwd', cwd: '/tmp' });
    api.links[0].handlers.onEvent({ type: 'data', seq: 3, data: 'new' });
    resolve({ available: true, runs: [] });
    await pending;
    expect(store.getRun('a').output).toBe('new');
    expect(store.getRun('a').run?.state).toBe('running');
  });
  it('discovers another window’s run even while an existing run is producing output', async () => {
    const store = new CommandRunsStore('local');
    cleanup.push(store.subscribeRun('a', vi.fn()), store.subscribeRun('b', vi.fn()));
    await store.start({ runId: 'a', command: 'pwd', cwd: '/tmp' });
    let resolve!: (value: unknown) => void;
    api.list.mockReturnValue(new Promise((done) => { resolve = done; }));
    const pending = store.refresh();
    api.links[0].handlers.onEvent({ type: 'data', seq: 5, data: 'fresh' });
    resolve({ available: true, runs: [run('a'), run('b')] });
    await pending;
    expect(store.getRun('a').output).toBe('fresh');
    expect(store.getRun('b').run?.instance).toBe('one');
    expect(api.links.map((link) => link.id)).toEqual(['a', 'b']);
  });
  it('refreshes availability on focus and a phone-off refusal, retaining the error in the footer', async () => {
    const store = new CommandRunsStore('local');
    cleanup.push(store.subscribeAvailability(vi.fn()));
    await store.refresh();
    window.dispatchEvent(new Event('focus'));
    await store.refresh();
    expect(api.list).toHaveBeenCalledTimes(2);
    api.start.mockRejectedValue(new api.ApiError(403, 'command_run_phone_off', 'Terminal is off'));
    api.list.mockResolvedValue({ available: false, runs: [], reason: 'phone-off', message: 'Enable Terminal on your computer.' });
    await store.start({ runId: 'a', command: 'pwd', cwd: '/tmp' });
    expect(api.list).toHaveBeenCalledTimes(3);
    expect(store.getAvailability()?.available).toBe(false);
    expect(store.getRun('a').error).toBe('Terminal is off');
  });
  it('clears a run and ignores its late output', async () => {
    const store = new CommandRunsStore('local');
    cleanup.push(store.subscribeRun('a', vi.fn()));
    await store.start({ runId: 'a', command: 'pwd', cwd: '/tmp' });
    await store.clear('a');
    api.links[0].handlers.onEvent({ type: 'data', seq: 1, data: 'x' });
    expect(store.getRun('a').run).toBeUndefined();
    expect(store.getRun('a').output).toBe('');
  });
});
