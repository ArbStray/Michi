import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatStreamEvent } from 'michi-shared';
import { ChatHub, TurnGuardError } from '../src/agents/chatHub';
import type { AgentSession } from '../src/agents/types';
import type { NormalizedEvent } from '../src/services/chatEvents';

function fixture() {
  const writes: string[] = [];
  const events: ChatStreamEvent[] = [];
  let sends = 0;
  let claims = 0;
  const hub = new ChatHub({
    titleGenerator: null,
    workspaceIdForNode: () => 'ws',
    lookupDurableTurn: () => null,
    persistence: {
      begin: () => { writes.push('begin'); },
      checkpoint: () => { writes.push('checkpoint'); },
      finalize: () => { writes.push('finalize'); },
    },
  });
  hub.subscribe('node', { send: event => events.push(event), close() {} });
  const session: AgentSession = {
    id: 'node', runtimeId: 'kiro', getHistory: () => [], getPendingAssistant: () => undefined,
    claimTurn: () => { claims++; return () => {}; },
    send: async function* () { sends++; yield { kind: 'turn_end', stopReason: 'end_turn' }; },
    cancel() {},
  };
  const args = { chatId: 'node', nodeId: 'node', text: 'keep this message', turnId: 'refused', session };
  const untouched = () => {
    assert.deepEqual(writes, []);
    assert.deepEqual(events, []);
    assert.equal(sends, 0);
    assert.equal(hub.isBusy('node'), false);
    assert.equal(hub.getSnapshot('node'), null);
  };
  return { hub, session, args, untouched, claims: () => claims };
}

const notStarted = (error: unknown) => error instanceof TurnGuardError
  && error.code === 'turn_begin_failed'
  && error.message === 'Message not started: the backend is restarting. Please try again.';

test('shutdown refuses an ordinary turn before claiming, persisting or broadcasting', async () => {
  const f = fixture();
  f.hub.prepareForShutdown();
  await assert.rejects(f.hub.startTurn(f.args), notStarted);
  f.untouched();
  assert.equal(f.claims(), 0);
});

test('shutdown during the runtime claim refuses the turn before durable begin', async () => {
  const f = fixture();
  f.session.claimTurn = () => { f.hub.prepareForShutdown(); return () => {}; };
  await assert.rejects(f.hub.startTurn(f.args), notStarted);
  f.untouched();
});

test('a requested turn queued before shutdown cannot begin after it', async () => {
  const f = fixture();
  const queued = f.hub.startRequestedSelfTurn(f.args);
  f.hub.prepareForShutdown();
  await assert.rejects(queued, notStarted);
  f.untouched();
});

test('a runtime turn queued before shutdown is cancelled and drained without durable begin', async () => {
  const f = fixture();
  let cancelled = 0;
  let drained = 0;
  const events = (async function* (): AsyncIterableIterator<NormalizedEvent> {
    drained++;
    yield { kind: 'chunk', text: 'unseen answer' };
    drained++;
    yield { kind: 'turn_end', stopReason: 'end_turn' };
  })();
  f.hub.startSelfTurn({ chatId: 'node', nodeId: 'node', events, cancel: () => { cancelled++; } });
  f.hub.prepareForShutdown();
  for (let i = 0; i < 20 && f.hub.hasPendingSelfTurn('node'); i++) {
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  f.untouched();
  assert.equal(cancelled, 1);
  assert.equal(drained, 2);
});
