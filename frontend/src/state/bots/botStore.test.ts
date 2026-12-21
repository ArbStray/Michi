import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotTaskDto, BotTasksResponse } from 'michi-shared';
import { fixtureTask } from '../../components/terminal/bots/botTaskFixtures';
import { botItem, ledgerLine } from '../../components/terminal/bots/botTestFixtures';
import { receiveBotsChangedFrame, receiveBotsFeedOpened } from './botsChangedFeed';

const api = vi.hoisted(() => ({
  fetchBots: vi.fn(),
  fetchBotTasks: vi.fn(),
  fetchBotTask: vi.fn(),
  fetchBotLedger: vi.fn(),
  markBotTaskDone: vi.fn(),
  stopBotTask: vi.fn(),
  createBot: vi.fn(),
  updateBot: vi.fn(),
  archiveBot: vi.fn(),
}));
vi.mock('../../services/api/bots', () => api);

const store = await import('./botStore');

/** A promise this test settles when it chooses. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const flushFeed = () => vi.advanceTimersByTimeAsync(100);
const tasksOf = (botId: string) => store.getBotStore().tasks[botId];
const send = (event: object) => receiveBotsChangedFrame('local', JSON.stringify({ at: 1, ...event }));

beforeEach(() => {
  store.resetBotStoreForTests();
  for (const fn of Object.values(api)) fn.mockReset();
  // The feed listener joins on the first subscriber.
  store.subscribeBotStore(() => {});
});
afterEach(() => vi.useRealTimers());

describe('Bot store', () => {
  it('reads the Bot list and each Bot\'s Tasks ahead, once, and keeps them current with no one subscribed', async () => {
    vi.useFakeTimers();
    store.resetBotStoreForTests();
    api.fetchBots.mockResolvedValue([botItem({ id: 'michi' }), botItem({ id: 'builder', name: 'Builder' })]);
    api.fetchBotTasks.mockResolvedValue({ tasks: [fixtureTask('r1')], outgoing: [] });
    await store.readBotsAhead();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getBotStore().bots.status).toBe('ready');
    expect(api.fetchBotTasks.mock.calls.map((call) => call[0])).toEqual(['michi', 'builder']);
    expect(tasksOf('builder').status).toBe('ready');
    await store.readBotsAhead();
    expect(api.fetchBots).toHaveBeenCalledTimes(1);
    expect(api.fetchBotTasks).toHaveBeenCalledTimes(2);
    send({ change: 'bot', botId: 'builder', workspaceId: 'w1' });
    await flushFeed();
    expect(api.fetchBots).toHaveBeenCalledTimes(2);
  });

  it('drops a list reply that a newer read or a Stop overtook', async () => {
    const slow = deferred<BotTasksResponse>();
    const fast = deferred<BotTasksResponse>();
    api.fetchBotTasks.mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise);
    const first = store.loadBotTasks('builder');
    const second = store.loadBotTasks('builder');
    fast.resolve({ tasks: [fixtureTask('r1', { title: 'new' })], outgoing: [] });
    await second;
    slow.resolve({ tasks: [fixtureTask('r1', { title: 'old' })], outgoing: [] });
    await first;
    expect(tasksOf('builder').tasks[0].title).toBe('new');

    // A list read that started before a Stop keeps the stopped task.
    const listed = deferred<BotTasksResponse>();
    api.fetchBotTasks.mockReturnValueOnce(listed.promise);
    const read = store.loadBotTasks('builder');
    api.stopBotTask.mockResolvedValueOnce(fixtureTask('r1', { title: 'new', state: 'stopped' }));
    await store.stopBotTaskAction(tasksOf('builder').tasks[0]);
    listed.resolve({ tasks: [fixtureTask('r1', { title: 'new', state: 'running' })], outgoing: [] });
    await read;
    expect(tasksOf('builder').tasks[0].state).toBe('stopped');
  });

  it('marks done on the row revision shown and puts the reply in every list that shows the task', async () => {
    const handed = fixtureTask('r9', { botId: 'reviewer', rev: 4 });
    api.fetchBotTasks.mockImplementation(async (botId: string) => (botId === 'builder'
      ? { tasks: [], outgoing: [handed] } : { tasks: [handed], outgoing: [] }));
    await store.loadBotTasks('builder');
    await store.loadBotTasks('reviewer');
    api.markBotTaskDone.mockResolvedValueOnce({ ...handed, state: 'done', rev: 5 } satisfies BotTaskDto);
    await store.markBotTaskDoneAction(handed);
    expect(api.markBotTaskDone).toHaveBeenCalledWith('reviewer', handed.ref, 4);
    expect(tasksOf('builder').outgoing[0].state).toBe('done');
    expect(tasksOf('reviewer').tasks[0].state).toBe('done');
  });

  it('refetches only the row a task frame names, and every list for a row none holds yet', async () => {
    vi.useFakeTimers();
    api.fetchBots.mockResolvedValue([botItem()]);
    api.fetchBotTasks.mockResolvedValue({ tasks: [fixtureTask('r1')], outgoing: [] });
    await store.loadBots();
    await store.loadBotTasks('builder');
    api.fetchBots.mockClear();
    api.fetchBotTasks.mockClear();
    api.fetchBotTask.mockResolvedValue(fixtureTask('r1', { state: 'waiting_user' }));

    send({ change: 'task', botId: 'builder', workspaceId: 'w1', rowId: 'r1' });
    send({ change: 'task', botId: 'builder', workspaceId: 'w1', rowId: 'r1' });
    await flushFeed();
    expect(api.fetchBotTask).toHaveBeenCalledTimes(1);
    expect(api.fetchBotTask).toHaveBeenCalledWith('builder', { workspaceId: 'w1', databaseId: 'tasks', rowId: 'r1' });
    expect(api.fetchBotTasks).not.toHaveBeenCalled();
    // Counts and previews move with the tasks.
    expect(api.fetchBots).toHaveBeenCalledTimes(1);
    expect(tasksOf('builder').tasks[0].state).toBe('waiting_user');

    send({ change: 'task', botId: 'reviewer', workspaceId: 'w1', rowId: 'r2' });
    await flushFeed();
    expect(api.fetchBotTasks).toHaveBeenCalledWith('builder');
  });

  it('reads a ledger head again on its frame and keeps the older pages already read', async () => {
    vi.useFakeTimers();
    api.fetchBotLedger.mockResolvedValueOnce({ lines: [ledgerLine(9), ledgerLine(8)], cursorSeq: 8, nextBefore: 8 });
    await store.loadBotLedger('builder');
    api.fetchBotLedger.mockResolvedValueOnce({ lines: [ledgerLine(7)], cursorSeq: 8, nextBefore: null });
    await store.loadOlderBotLedger('builder', 8);
    api.fetchBotLedger.mockResolvedValueOnce({ lines: [ledgerLine(10), ledgerLine(9)], cursorSeq: 10, nextBefore: 9 });
    send({ change: 'ledger', botId: 'builder', workspaceId: 'w1' });
    send({ change: 'ledger', botId: 'scout', workspaceId: 'w1' });
    await flushFeed();
    const ledger = store.getBotStore().ledgers.builder;
    expect(ledger.lines.map((line) => line.seq)).toEqual([10, 9, 8, 7]);
    expect(ledger.cursorSeq).toBe(10);
    expect(ledger.nextBefore).toBeNull();
    // A ledger nobody opened is not read.
    expect(api.fetchBotLedger).toHaveBeenCalledTimes(3);
  });

  it('reads everything it holds again when the feed reopens', async () => {
    vi.useFakeTimers();
    api.fetchBots.mockResolvedValue([botItem()]);
    api.fetchBotTasks.mockResolvedValue({ tasks: [], outgoing: [] });
    await store.loadBots();
    await store.loadBotTasks('builder');
    api.fetchBots.mockClear();
    api.fetchBotTasks.mockClear();
    receiveBotsFeedOpened('local');
    await flushFeed();
    expect(api.fetchBots).toHaveBeenCalledTimes(1);
    expect(api.fetchBotTasks).toHaveBeenCalledWith('builder');
  });

  it('lists live Bots only and keeps a Save that landed after a list read started', async () => {
    const listed = deferred<ReturnType<typeof botItem>[]>();
    api.fetchBots.mockReturnValueOnce(listed.promise);
    const read = store.loadBots();
    api.updateBot.mockResolvedValueOnce({ ...botItem({ name: 'Maker', revision: 8 }) });
    await store.updateBotAction('builder', { name: 'Maker', expectRevision: 7 });
    listed.resolve([botItem({ pendingCount: 2 }), botItem({ id: 'gone', name: 'Gone', archivedAt: 5 })]);
    await read;
    const bots = store.getBotStore().bots.bots;
    expect(bots.map((bot) => bot.id)).toEqual(['builder']);
    expect(bots[0]).toMatchObject({ name: 'Maker', revision: 8, pendingCount: 2 });
  });

  it('keeps a Bot created while an older list read was out', async () => {
    const listed = deferred<ReturnType<typeof botItem>[]>();
    // The read create starts afterwards never answers here.
    api.fetchBots.mockReturnValueOnce(listed.promise).mockReturnValueOnce(new Promise(() => {}));
    const read = store.loadBots();
    api.createBot.mockResolvedValueOnce(botItem({ id: 'planner', name: 'Planner' }));
    await store.createBotAction({ name: 'Planner' } as never);
    listed.resolve([botItem()]);
    await read;
    expect(store.getBotStore().bots.bots.map((bot) => bot.id)).toEqual(['builder', 'planner']);
  });
});
