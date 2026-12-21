import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatStreamEvent, DurableTurnSnapshot } from 'michi-shared';
import { ChatHub } from '../src/agents/chatHub';
import type { AgentSession, CompactResult, SteerResult } from '../src/agents/types';
import type { NormalizedEvent } from '../src/services/chatEvents';
import { clearSessionHandoffReceipt, sessionHandoffReceipt, setSessionHandoffReceipt } from '../src/services/handoffReceipt';
import { CANCEL_TIMEOUT_MS } from '../src/config/constants';

function iterator(events: NormalizedEvent[]): AsyncIterableIterator<NormalizedEvent> {
  let index = 0;
  return {
    [Symbol.asyncIterator]() { return this; },
    async next() {
      return index < events.length
        ? { done: false, value: events[index++] }
        : { done: true, value: undefined };
    },
  };
}

function delayedIterator(events: NormalizedEvent[], gate: { release: () => void }): AsyncIterableIterator<NormalizedEvent> {
  let index = 0;
  let resolveGate: () => void = () => {};
  const opened = new Promise<void>((resolve) => { resolveGate = resolve; });
  gate.release = resolveGate;
  return {
    [Symbol.asyncIterator]() { return this; },
    async next() {
      if (index === 0) await opened;
      return index < events.length
        ? { done: false, value: events[index++] }
        : { done: true, value: undefined };
    },
  };
}

function hub(): ChatHub {
  const noop = (_snapshot: DurableTurnSnapshot) => {};
  return new ChatHub({
    retentionMs: 5_000,
    workspaceIdForNode: () => 'workspace-a',
    persistence: { begin: noop, checkpoint: noop, finalize: noop },
  });
}

function mockSession(opts: {
  events: NormalizedEvent[] | AsyncIterableIterator<NormalizedEvent>;
  cancelAck?: boolean;
  steer?: (text: string) => Promise<SteerResult>;
  followUp?: (text: string) => Promise<SteerResult>;
  compact?: (instructions?: string) => Promise<CompactResult>;
  clearQueue?: () => void;
}): AgentSession {
  const events = Array.isArray(opts.events) ? iterator(opts.events) : opts.events;
  return {
    id: 'node-a',
    runtimeId: 'pi',
    getHistory: () => [],
    getPendingAssistant: () => undefined,
    send: async function* () {
      for await (const ev of events) yield ev;
    },
    cancel: () => (opts.cancelAck === undefined ? undefined : { acknowledged: opts.cancelAck }),
    steer: opts.steer,
    followUp: opts.followUp,
    compact: opts.compact,
    clearQueue: opts.clearQueue,
  };
}

describe('ChatHub provenance', () => {
  it('stamps source and confidence on every event', async () => {
    const chatHub = hub();
    const events: ChatStreamEvent[] = [];
    chatHub.subscribe('node-a', { send: (ev) => events.push(ev), close: () => {} });
    const started = await chatHub.startTurn({
      chatId: 'node-a',
      nodeId: 'node-a',
      text: 'hello',
      session: mockSession({
        events: [
          { kind: 'chunk', text: 'hi' },
          { kind: 'turn_end', stopReason: 'end_turn' },
        ],
      }),
    });
    await started.done;
    assert.ok(events.some((ev) => ev.event === 'done'));
    assert.ok(events.every((ev) => ev.data.source && ev.data.confidence));
  });
});

describe('cancel phase', () => {
  it('late end-of-stream cannot publish an old overview after the next turn starts', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const chatHub = hub();
    let releaseOld!: () => void;
    let initialSent!: () => void;
    const oldGate = new Promise<void>((resolve) => { releaseOld = resolve; });
    const ready = new Promise<void>((resolve) => { initialSent = resolve; });
    const first = await chatHub.startTurn({
      chatId: 'node-a', nodeId: 'node-a', text: 'old', turnId: 'old-overview',
      session: mockSession({ events: (async function* (): AsyncIterableIterator<NormalizedEvent> {
        yield { kind: 'chunk', text: '[BRANCH-OVERVIEW: Old turn summary]' };
        initialSent();
        await oldGate;
      })() }),
    });
    await ready;
    chatHub.cancel('node-a', first.turnId);
    t.mock.timers.tick(CANCEL_TIMEOUT_MS);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const nextGate = { release() {} };
    const second = await chatHub.startTurn({
      chatId: 'node-a', nodeId: 'node-a', text: 'new', turnId: 'new-overview',
      session: mockSession({ events: delayedIterator([{ kind: 'turn_end' }], nextGate) }),
    });
    const events: ChatStreamEvent[] = [];
    chatHub.subscribe('node-a', { send: (event) => events.push(event), close() {} });
    events.length = 0;
    releaseOld();
    await first.done;
    const lateEvents = [...events];
    nextGate.release();
    await second.done;
    assert.deepEqual(lateEvents, [], 'ended turns must not append overview/checkpoint events');
  });

  it('cancel timeout and runtime completion share one in-flight durable finalization', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let commit!: () => void;
    const committed = new Promise<void>((resolve) => { commit = resolve; });
    let finalizeCalls = 0;
    const chatHub = new ChatHub({
      workspaceIdForNode: () => 'workspace-a',
      persistence: { begin() {}, checkpoint() {}, finalize() { finalizeCalls += 1; return committed; } },
    });
    const gate = { release: () => {} };
    const events: ChatStreamEvent[] = [];
    chatHub.subscribe('node-a', { send: (event) => events.push(event), close() {} });
    const first = await chatHub.startTurn({
      chatId: 'node-a', nodeId: 'node-a', text: 'old',
      session: mockSession({ events: delayedIterator([{ kind: 'turn_end' }], gate) }),
    });
    chatHub.cancel('node-a', first.turnId);
    t.mock.timers.tick(CANCEL_TIMEOUT_MS);
    gate.release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const callsBeforeCommit = finalizeCalls;
    assert.equal(events.filter((event) => event.event === 'done').length, 0);
    commit();
    await first.done;
    assert.equal(callsBeforeCommit, 1);
    assert.equal(events.filter((event) => event.event === 'done').length, 1);
  });

  it('late completion of a force-cancelled turn cannot finalize twice or tear down the next turn', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const finalized: string[] = [];
    const chatHub = new ChatHub({
      retentionMs: 60_000, workspaceIdForNode: () => 'workspace-a',
      persistence: { begin() {}, checkpoint() {}, finalize(snapshot) { finalized.push(snapshot.turnId); } },
    });
    const oldGate = { release: () => {} };
    const newGate = { release: () => {} };
    const first = await chatHub.startTurn({
      chatId: 'node-a', nodeId: 'node-a', text: 'old', turnId: 'old-turn',
      session: mockSession({ events: delayedIterator([{ kind: 'chunk', text: 'stale' }, { kind: 'turn_end' }], oldGate) }),
    });
    chatHub.cancel('node-a', first.turnId);
    t.mock.timers.tick(CANCEL_TIMEOUT_MS);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(chatHub.isActive('node-a'), false);
    const second = await chatHub.startTurn({
      chatId: 'node-a', nodeId: 'node-a', text: 'new', turnId: 'new-turn',
      session: mockSession({ events: delayedIterator([{ kind: 'turn_end' }], newGate) }),
    });
    let closed = 0;
    const events: ChatStreamEvent[] = [];
    chatHub.subscribeTurn('node-a', second.turnId, { send: (event) => events.push(event), close: () => { closed += 1; } });
    oldGate.release();
    await first.done;
    const ownerAfterOldCleanup = chatHub.activeOwnerTurnId('node-a');
    const closedAfterOldCleanup = closed;
    const finalizedAfterOldCleanup = [...finalized];
    newGate.release();
    await second.done;
    assert.deepEqual(finalizedAfterOldCleanup, ['old-turn'], 'old turn must be finalized only once');
    assert.equal(ownerAfterOldCleanup, second.turnId, 'old finally must not drop the new active session');
    assert.equal(closedAfterOldCleanup, 0, 'old finally must not close the next SSE subscription');
    assert.ok(events.every((event) => event.data.turnId === second.turnId));
  });

  it('emits requested then acknowledged then settled only on terminal done', async () => {
    const chatHub = hub();
    const events: ChatStreamEvent[] = [];
    const gate = { release: () => {} };
    chatHub.subscribe('node-a', { send: (ev) => events.push(ev), close: () => {} });
    const started = await chatHub.startTurn({
      chatId: 'node-a',
      nodeId: 'node-a',
      text: 'hello',
      session: mockSession({
        events: delayedIterator([{ kind: 'chunk', text: 'hi' }, { kind: 'turn_end' }], gate),
        cancelAck: true,
      }),
    });
    assert.equal(chatHub.cancel('node-a', started.turnId), true);
    gate.release();
    await started.done;
    const phases = events.filter((ev) => ev.event === 'cancel_phase').map((ev) => ev.data.phase);
    assert.deepEqual(phases, ['requested', 'acknowledged', 'settled']);
    assert.ok(events.some((ev) => ev.event === 'done'));
  });

  it('does not emit acknowledged when cancel() has no ack', async () => {
    const chatHub = hub();
    const events: ChatStreamEvent[] = [];
    const gate = { release: () => {} };
    chatHub.subscribe('node-a', { send: (ev) => events.push(ev), close: () => {} });
    const started = await chatHub.startTurn({
      chatId: 'node-a',
      nodeId: 'node-a',
      text: 'hello',
      session: mockSession({
        events: delayedIterator([{ kind: 'turn_end' }], gate),
      }),
    });
    chatHub.cancel('node-a', started.turnId);
    gate.release();
    await started.done;
    const phases = events.filter((ev) => ev.event === 'cancel_phase').map((ev) => ev.data.phase);
    assert.deepEqual(phases, ['requested', 'settled']);
  });

  it('does not settle when a subscriber disconnects', async () => {
    const chatHub = hub();
    const events: ChatStreamEvent[] = [];
    const gate = { release: () => {} };
    const detach = chatHub.subscribe('node-a', { send: (ev) => events.push(ev), close: () => {} });
    const started = await chatHub.startTurn({
      chatId: 'node-a',
      nodeId: 'node-a',
      text: 'hello',
      session: mockSession({
        events: delayedIterator([{ kind: 'chunk', text: 'still going' }, { kind: 'turn_end' }], gate),
      }),
    });
    detach();
    assert.equal(chatHub.isActive('node-a'), true);
    assert.equal(events.some((ev) => ev.event === 'cancel_phase' && ev.data.phase === 'settled'), false);
    gate.release();
    await started.done;
  });
});

describe('ChatHub optional session methods', () => {
  it('returns invisible when steer is missing', async () => {
    const chatHub = hub();
    const gate = { release: () => {} };
    const started = await chatHub.startTurn({
      chatId: 'node-a',
      nodeId: 'node-a',
      text: 'hello',
      session: mockSession({ events: delayedIterator([{ kind: 'turn_end' }], gate) }),
    });
    const result = await chatHub.steer('node-a', 'inject');
    assert.deepEqual(result, { accepted: false, reason: 'invisible' });
    gate.release();
    await started.done;
  });

  it('forwards steer when the session implements it', async () => {
    const chatHub = hub();
    const events: ChatStreamEvent[] = [];
    const gate = { release: () => {} };
    chatHub.subscribe('node-a', { send: (ev) => events.push(ev), close: () => {} });
    const started = await chatHub.startTurn({
      chatId: 'node-a',
      nodeId: 'node-a',
      text: 'hello',
      session: mockSession({
        events: delayedIterator([{ kind: 'turn_end' }], gate),
        steer: async (text) => ({ accepted: true, pending: true, turnId: 'native-1' }),
      }),
    });
    const result = await chatHub.steer('node-a', 'wire input', { displayText: 'inject this turn', queueId: 'q1', userMetadata: { quotedText: 'quote' } });
    assert.equal(result.accepted, true);
    assert.equal(result.pending, true);
    assert.ok(events.some((ev) => ev.event === 'steer_accepted'));
    const accepted = events.find((ev) => ev.event === 'steer_accepted')!;
    assert.equal(accepted.data.text, 'inject this turn');
    assert.equal(accepted.data.messageId, result.message?.messageId);
    assert.equal(result.message?.assistantId, started.assistantId);
    assert.equal(result.message?.queueId, 'q1');
    gate.release();
    await started.done;
  });

  it('settles an in-flight steer before committing and broadcasting the terminal event', async () => {
    const snapshots: DurableTurnSnapshot[] = [];
    const chatHub = new ChatHub({ retentionMs: 10, workspaceIdForNode: () => 'workspace-a',
      persistence: { begin() {}, checkpoint() {}, finalize(snapshot) { snapshots.push(snapshot); } } });
    const events: ChatStreamEvent[] = [];
    chatHub.subscribe('node-a', { send: (event) => events.push(event), close() {} });
    const gate = { release() {} };
    let accept!: (result: SteerResult) => void;
    const started = await chatHub.startTurn({ chatId: 'node-a', nodeId: 'node-a', text: 'hello',
      session: mockSession({ events: delayedIterator([{ kind: 'turn_end' }], gate), steer: () => new Promise((resolve) => { accept = resolve; }) }) });
    const steering = chatHub.steer('node-a', 'Use cobalt');
    gate.release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(snapshots.length, 0);
    assert.equal((await chatHub.steer('node-a', 'too late')).accepted, false);
    accept({ accepted: true, pending: true });
    const result = await steering;
    await started.done;
    assert.equal(snapshots.length, 1);
    assert.equal(snapshots[0].steeredMessages?.[0].id, result.message?.messageId);
    assert.deepEqual(events.filter((e) => ['steer_accepted', 'done'].includes(e.event)).map((e) => e.event), ['steer_accepted', 'done']);
  });
});

const flush = async (rounds = 5) => {
  for (let i = 0; i < rounds; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};

/** A turn whose runtime runs until its Stop arrives, or forever when it ignores Stop. */
function stoppableSession(opts: { honoursStop: boolean; cancel?: () => unknown }): { session: AgentSession; release: () => void } {
  const gate = { release: () => {} };
  const session = mockSession({ events: delayedIterator([{ kind: 'turn_end', stopReason: 'cancelled' }], gate) });
  session.cancel = () => {
    if (opts.honoursStop) gate.release();
    return (opts.cancel?.() ?? undefined) as ReturnType<NonNullable<AgentSession['cancel']>>;
  };
  return { session, release: () => gate.release() };
}

describe('Stop: waiting for it, its deadline, early Stops and late acknowledgements', () => {
  it('cancelAndWait returns at once for an idle chat, and after the stopped turn ends for a running one', async () => {
    const chatHub = hub();
    await chatHub.cancelAndWait('node-a');
    const { session } = stoppableSession({ honoursStop: true });
    const started = await chatHub.startTurn({ chatId: 'node-a', nodeId: 'node-a', text: 'hello', session });
    assert.equal(chatHub.isActive('node-a'), true);
    await chatHub.cancelAndWait('node-a');
    assert.equal(chatHub.isActive('node-a'), false, 'it waits until the turn is over');
    assert.equal(await chatHub.whenTurnSettled(started.turnId), 'cancelled');
  });

  it('cancelAndWait gives up after its timeout when the runtime ignores Stop, and the turn stays for the force-finish', async () => {
    const chatHub = hub();
    const { session, release } = stoppableSession({ honoursStop: false });
    const started = await chatHub.startTurn({ chatId: 'node-a', nodeId: 'node-a', text: 'hello', session });
    const outcome = await Promise.race([
      chatHub.cancelAndWait('node-a', 20).then(() => 'returned'),
      new Promise<string>((resolve) => setTimeout(() => resolve('hung'), 2_000)),
    ]);
    assert.equal(outcome, 'returned');
    assert.equal(chatHub.isActive('node-a'), true, 'the timeout does not end the turn itself');
    assert.ok(chatHub.getSnapshot('node-a')?.cancelRequestedAt, 'the Stop is recorded');
    release();
    assert.equal(await chatHub.whenTurnSettled(started.turnId), 'cancelled');
  });

  it('a second Stop restarts the force-finish deadline instead of keeping the first one', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const chatHub = hub();
    const { session, release } = stoppableSession({ honoursStop: false });
    const events: ChatStreamEvent[] = [];
    chatHub.subscribe('node-a', { send: (event) => events.push(event), close() {} });
    const started = await chatHub.startTurn({ chatId: 'node-a', nodeId: 'node-a', text: 'hello', session });
    assert.equal(chatHub.cancel('node-a', started.turnId), true);
    t.mock.timers.tick(CANCEL_TIMEOUT_MS - 1_000);
    assert.equal(chatHub.cancel('node-a', started.turnId), true);
    t.mock.timers.tick(1_000);
    await flush();
    assert.equal(chatHub.isActive('node-a'), true, 'the first deadline no longer applies');
    t.mock.timers.tick(CANCEL_TIMEOUT_MS - 1_000);
    await flush();
    assert.equal(chatHub.isActive('node-a'), false, 'the second deadline force-finished the turn');
    assert.equal(events.filter((event) => event.event === 'done').length, 1);
    release();
    await started.done;
  });

  it("a Stop acknowledgement that arrives after a force-finish does not mark the next turn's cancel", async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const chatHub = new ChatHub({
      retentionMs: 60_000, workspaceIdForNode: () => 'workspace-a',
      persistence: { begin() {}, checkpoint() {}, finalize() {} },
    });
    let acknowledge!: (ack: { acknowledged: true }) => void;
    const lateAck = new Promise<{ acknowledged: true }>((resolve) => { acknowledge = resolve; });
    const old = stoppableSession({ honoursStop: false, cancel: () => lateAck });
    const first = await chatHub.startTurn({ chatId: 'node-a', nodeId: 'node-a', text: 'old', turnId: 'old-ack', session: old.session });
    chatHub.cancel('node-a', first.turnId);
    t.mock.timers.tick(CANCEL_TIMEOUT_MS);
    await flush();
    assert.equal(chatHub.isActive('node-a'), false);
    const next = stoppableSession({ honoursStop: true });
    const second = await chatHub.startTurn({ chatId: 'node-a', nodeId: 'node-a', text: 'new', turnId: 'new-ack', session: next.session });
    const events: ChatStreamEvent[] = [];
    chatHub.subscribeTurn('node-a', second.turnId, { send: (event) => events.push(event), close() {} });
    acknowledge({ acknowledged: true });
    await flush();
    assert.deepEqual(events.filter((event) => event.event === 'cancel_phase'), [], 'the late ack reached no turn');
    assert.equal(chatHub.isActive('node-a'), true);
    next.release();
    old.release();
    await Promise.all([first.done, second.done]);
  });

  it('a Stop that beat its turn holds that id off until the retention window ends', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const held = new ChatHub({ retentionMs: 1_000, workspaceIdForNode: () => 'workspace-a', persistence: { begin() {}, checkpoint() {}, finalize() {} } });
    assert.equal(held.cancel('node-a', 'early-turn'), false, 'nothing was running');
    await assert.rejects(
      held.startTurn({ chatId: 'node-a', nodeId: 'node-a', text: 'x', turnId: 'early-turn', session: mockSession({ events: [{ kind: 'turn_end' }] }) }),
      /cancelled before it started/,
    );
    const expired = new ChatHub({ retentionMs: 1_000, workspaceIdForNode: () => 'workspace-a', persistence: { begin() {}, checkpoint() {}, finalize() {} } });
    expired.cancel('node-a', 'late-turn');
    t.mock.timers.tick(1_000);
    const started = await expired.startTurn({ chatId: 'node-a', nodeId: 'node-a', text: 'x', turnId: 'late-turn', session: mockSession({ events: [{ kind: 'turn_end' }] }) });
    await started.done;
    assert.equal(await expired.whenTurnSettled('late-turn'), 'completed');
  });
});

describe('a failed turn whose final write fails too', () => {
  it('ends in a recoverable persistence error, unsettled, and tells the listeners it was not persisted', async () => {
    const chatHub = new ChatHub({
      retentionMs: 5_000, workspaceIdForNode: () => 'workspace-a',
      persistence: { begin() {}, checkpoint() {}, finalize() { throw new Error('disk full'); } },
    });
    const finalized: Array<{ persisted: boolean; outcome: string }> = [];
    chatHub.onTurnFinalized((turn) => { finalized.push({ persisted: turn.persisted, outcome: turn.outcome }); });
    const events: ChatStreamEvent[] = [];
    chatHub.subscribe('node-a', { send: (event) => events.push(event), close() {} });
    const started = await chatHub.startTurn({ chatId: 'node-a', nodeId: 'node-a', text: 'hello',
      session: mockSession({ events: [{ kind: 'chunk', text: 'partial' }, { kind: 'runtime_error', error: 'model overloaded' }] }) });
    await started.done;
    const errors = events.filter((event) => event.event === 'error');
    assert.equal(errors.length, 1, 'only the persistence error reaches the window');
    assert.equal(errors[0].data.code, 'turn_persistence_failed');
    assert.match(String(errors[0].data.message), /could not be committed: disk full/);
    assert.equal(chatHub.getSnapshot('node-a')?.lastPersistenceError?.message, 'disk full');
    assert.equal(await chatHub.whenTurnSettled(started.turnId), null, 'an uncommitted end is not a settled status');
    assert.deepEqual(finalized, [{ persisted: false, outcome: 'error' }]);
  });
});

describe('a steer the runtime refuses', () => {
  it('passes the refusal through and shows no accepted steer', async () => {
    const chatHub = hub();
    const events: ChatStreamEvent[] = [];
    chatHub.subscribe('node-a', { send: (event) => events.push(event), close() {} });
    const gate = { release: () => {} };
    const started = await chatHub.startTurn({ chatId: 'node-a', nodeId: 'node-a', text: 'hello',
      session: mockSession({ events: delayedIterator([{ kind: 'turn_end' }], gate), steer: async () => ({ accepted: false, reason: 'no_active_turn' }) }) });
    assert.deepEqual(await chatHub.steer('node-a', 'also this'), { accepted: false, reason: 'no_active_turn' });
    gate.release();
    await started.done;
    assert.equal(events.some((event) => event.event === 'steer_accepted'), false);
    assert.equal(chatHub.getSnapshot('node-a')?.snapshot.steeredMessages?.length ?? 0, 0);
  });
});

describe('Agent Run invocation anchoring', () => {
  /** A hub whose durable turn rows are what persistence began and finalized. */
  function durableHub() {
    const rows = new Map<string, DurableTurnSnapshot>();
    const write = (snapshot: DurableTurnSnapshot) => { rows.set(snapshot.turnId, snapshot); };
    const chatHub = new ChatHub({
      retentionMs: 5_000,
      workspaceIdForNode: () => 'workspace-a',
      persistence: { begin: write, checkpoint() {}, finalize: write },
      lookupDurableTurn: (turnId) => {
        const row = rows.get(turnId);
        return row ? { turnId: row.turnId, nodeId: row.nodeId, assistantId: row.assistantId, status: row.status } : null;
      },
    });
    return chatHub;
  }

  it('resolves the active turn for its own owner only, by runtime session and node, and forgets it once the turn ends', async () => {
    const chatHub = durableHub();
    const gate = { release: () => {} };
    const started = await chatHub.startTurn({
      chatId: 'runtime-session-a', nodeId: 'node-a', text: 'hello', turnId: 'turn-anchor', ownerUserId: 'user-a',
      session: mockSession({ events: delayedIterator([{ kind: 'turn_end' }], gate) }),
    });
    const ask = (ownerUserId: string, runtimeSessionId: string | null = 'runtime-session-a', nodeId = 'node-a') =>
      chatHub.resolveActiveInvocationAnchor({ runtimeSessionId, nodeId, ownerUserId, runtimeToolCallId: 'call-1' });
    assert.deepEqual(ask('user-a'), { turnId: 'turn-anchor', messageId: started.assistantId, toolCallId: 'call-1' });
    assert.equal(ask('user-b'), null, 'another owner does not resolve this owner\'s turn');
    assert.equal(ask('user-a', 'runtime-session-a', 'node-b'), null, 'a turn of another node');
    assert.equal(ask('user-a', null), null, 'the node id alone names no chat keyed by its runtime session');
    assert.equal(chatHub.activeTurnIdForNode('node-a'), 'turn-anchor');
    assert.equal(chatHub.activeTurnIdForNode('node-a', 'turn-anchor'), 'turn-anchor');
    assert.equal(chatHub.activeTurnIdForNode('node-a', 'turn-other'), null);
    assert.equal(chatHub.activeTurnIdForNode('node-b'), null);
    assert.equal(chatHub.requestedTurnStatus('turn-anchor'), 'active');
    assert.equal(chatHub.requestedTurnStatus('turn-unknown'), null);
    gate.release();
    await started.done;
    assert.equal(ask('user-a'), null, 'an ended turn anchors nothing');
    assert.equal(chatHub.activeTurnIdForNode('node-a'), null);
    assert.equal(chatHub.requestedTurnStatus('turn-anchor'), 'completed');
  });

  it('an ownerless turn anchors a call from any owner', async () => {
    const chatHub = durableHub();
    const gate = { release: () => {} };
    const started = await chatHub.startTurn({
      chatId: 'node-a', nodeId: 'node-a', text: 'hello', turnId: 'turn-ownerless', ownerUserId: null,
      session: mockSession({ events: delayedIterator([{ kind: 'turn_end' }], gate) }),
    });
    assert.deepEqual(
      chatHub.resolveActiveInvocationAnchor({ runtimeSessionId: null, nodeId: 'node-a', ownerUserId: 'user-b', runtimeToolCallId: null }),
      { turnId: 'turn-ownerless', messageId: started.assistantId, toolCallId: null },
    );
    gate.release();
    await started.done;
  });
});

describe('a compaction inside a turn', () => {
  it('refuses another idle compaction without calling the session twice', async () => {
    const chatHub = hub();
    let finish!: () => void;
    let calls = 0;
    const session = mockSession({
      events: [],
      compact: async () => {
        calls++;
        await new Promise<void>((resolve) => { finish = resolve; });
        return { started: true, completed: true };
      },
    });
    const first = chatHub.compact('node-a', undefined, session);
    try {
      assert.deepEqual(await chatHub.compact('node-a', undefined, session),
        { started: false, detail: 'This conversation is already compacting.' });
      assert.equal(calls, 1);
      assert.equal(chatHub.refusesPersonTurn('node-a'), true);
    } finally {
      finish();
      await first;
    }
    assert.equal(chatHub.refusesPersonTurn('node-a'), false);
  });

  it('a late compaction result cannot append events to a newer turn', async () => {
    const chatHub = hub();
    const firstGate = { release() {} };
    let finish!: () => void;
    const session = mockSession({
      events: delayedIterator([{ kind: 'turn_end' }], firstGate),
      compact: () => new Promise((resolve) => { finish = () => resolve({ started: true, completed: true }); }),
    });
    const first = await chatHub.startTurn({ chatId: 'node-a', nodeId: 'node-a', text: 'first', session });
    const compaction = chatHub.compact('node-a');
    firstGate.release();
    await first.done;
    const events: ChatStreamEvent[] = [];
    const stop = chatHub.subscribe('node-a', { send: (event) => events.push(event), close() {} });
    const secondGate = { release() {} };
    const second = await chatHub.startTurn({
      chatId: 'node-a', nodeId: 'node-a', text: 'second',
      session: mockSession({ events: delayedIterator([{ kind: 'turn_end' }], secondGate) }),
    });
    try {
      events.length = 0;
      finish();
      await compaction;
      assert.equal(events.some((event) => event.event === 'compaction_start' || event.event === 'compaction_end'), false);
    } finally {
      secondGate.release();
      await second.done;
      stop();
    }
  });

  /** A host block the session holds once a turn delivers it, until forget(); a turn prepared before forget() delivers nothing. */
  function heldBlock(text: string) {
    const held = new WeakMap<AgentSession, { held: boolean; epoch: number }>();
    return {
      prepare({ session }: { session: AgentSession }) {
        const state = held.get(session) ?? { held: false, epoch: 0 };
        held.set(session, state);
        if (state.held) return null;
        const epoch = state.epoch;
        return { text, delivered: () => { if (state.epoch === epoch) state.held = true; } };
      },
      forget(session: AgentSession) {
        const state = held.get(session);
        if (state) { state.held = false; state.epoch += 1; }
      },
    };
  }

  function recordingSession() {
    const inputs: Array<{ memoryContext?: string; instructionsContext?: string }> = [];
    let next: NormalizedEvent[] = [];
    const session: AgentSession = {
      id: 'node-a', runtimeId: 'pi', getHistory: () => [], getPendingAssistant: () => undefined,
      send: (_text, input) => {
        inputs.push({ memoryContext: input?.memoryContext, instructionsContext: input?.instructionsContext });
        const events = [...next, { kind: 'turn_end', stopReason: 'end_turn' } as NormalizedEvent];
        next = [];
        return iterator(events);
      },
      cancel: () => undefined,
    };
    return { session, inputs, then(events: NormalizedEvent[]) { next = events; } };
  }

  for (const kind of ['compaction_start', 'compaction_end'] as const) {
    it(`${kind} alone makes the next turn carry Michi Memory and the workspace instructions again; a turn without one does not`, async () => {
      const chatHub = new ChatHub({
        retentionMs: 50,
        workspaceIdForNode: () => 'workspace-a',
        lookupDurableTurn: () => null,
        pageManifestBuilder: () => '',
        persistence: { begin() {}, checkpoint() {}, finalize() {} },
        memoryInjector: heldBlock('<michi-memory>Reply in Chinese.</michi-memory>') as never,
        instructionsInjector: heldBlock('Use pnpm.') as never,
        delegationInjector: null,
      });
      const { session, inputs, then } = recordingSession();
      const turn = async () => { await (await chatHub.startTurn({ chatId: 'node-a', nodeId: 'node-a', text: 'hello', session })).done; };
      await turn();
      await turn();
      then([{ kind } as NormalizedEvent]);
      await turn();
      await turn();
      assert.deepEqual(inputs, [
        { memoryContext: '<michi-memory>Reply in Chinese.</michi-memory>', instructionsContext: 'Use pnpm.' },
        { memoryContext: undefined, instructionsContext: undefined },
        { memoryContext: undefined, instructionsContext: undefined },
        { memoryContext: '<michi-memory>Reply in Chinese.</michi-memory>', instructionsContext: 'Use pnpm.' },
      ]);
    });
  }
});


describe('rebuilt context receipt at the durable user-message boundary', () => {
  it('survives a failed begin and is persisted and broadcast only on the first successful turn', async () => {
    const session = mockSession({ events: [] });
    setSessionHandoffReceipt(session, { fromRuntime: 'claude', totalMessages: 2, carriedMessages: 2,
      headMessages: 2, tailMessages: 0, cutMessages: 0, wasCut: false, charsCut: 0,
      charsIncluded: 100, tokensIncluded: 25, budget: 112000, budgetTokens: 28000 });
    const receipt = sessionHandoffReceipt(session)!;
    const snapshots: DurableTurnSnapshot[] = [];
    let failBegin = true;
    const h = new ChatHub({ workspaceIdForNode: () => 'workspace-a', persistence: {
      begin(snapshot) { if (failBegin) throw new Error('disk full'); snapshots.push(snapshot); },
      checkpoint() {}, finalize() {},
    } });
    const events: ChatStreamEvent[] = [];
    h.subscribe('node-a', { send: event => events.push(event), close() {} });
    const args = { nodeId: 'node-a', chatId: 'node-a', session, text: 'next', userMetadata: { quotedText: 'keep this' } };
    await assert.rejects(h.startTurn(args), /disk full/);
    assert.equal(sessionHandoffReceipt(session), receipt);
    assert.equal(events.length, 0);
    failBegin = false;
    await (await h.startTurn(args)).done;
    assert.deepEqual(snapshots[0].userMessage!.metadata!.handoffReceipt, receipt);
    assert.deepEqual(events.find(e => e.event === 'turn_start')?.data.userMetadata, { quotedText: 'keep this', handoffReceipt: receipt });
    assert.equal(sessionHandoffReceipt(session), undefined);
    await (await h.startTurn(args)).done;
    assert.equal(snapshots[1].userMessage!.metadata!.handoffReceipt, undefined);
    const other = mockSession({ events: [] });
    setSessionHandoffReceipt(other, receipt);
    clearSessionHandoffReceipt(other);
    assert.equal(sessionHandoffReceipt(other), undefined);
  });
});
