import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatStreamEvent } from 'michi-shared';
import { bindBotUserInput } from '../src/agents/botUserInput';
import { stamp, type TurnLog } from '../src/agents/chatTurnLog';
import { botFixture } from './helpers/botTools';
import { botServices } from '../src/services/bots';
import { ChatHub } from '../src/agents/chatHub';
import type { NormalizedEvent } from '../src/services/chatEvents';

test('ask_user binds its stamped durable id before display and answers close that exact step', () => {
  const f = botFixture();
  f.setBinding({ ...f.main, role: 'task', task: f.task.ref });
  const source = { nodeId: 'main', ownerUserId: 'owner' };
  const log = { ...source, chatId: 'main', turnId: 'turn', assistantId: 'assistant', nextSeq: 7 } as TurnLog;
  const question = '😀'.repeat(35);
  const stamped = stamp(log, { event: 'user_input_request', data: { requestId: 4, questions: [{ question, options: [], multiSelect: false }] } });
  assert.equal(stamped.ev.data.seq, 7);
  bindBotUserInput(source, stamped.ev, f.services);
  assert.ok(f.task.request?.id.includes('turn'));
  assert.notEqual(f.task.request?.id, '4');
  assert.equal(Array.from(f.task.request!.short).length, 30);
  assert.equal(f.task.state, 'waiting_user');
  assert.deepEqual(f.records.filter(r => ['wait', 'transition'].includes(r.name)).map(r => r.name), ['wait', 'transition']);

  const resolved: ChatStreamEvent = { event: 'user_input_resolved', data: {
    requestId: 4, interactionId: f.task.request!.id, answers: [{ question, answer: 'Option B' }],
  } };
  bindBotUserInput(source, { ...resolved, data: { ...resolved.data, interactionId: 'old' } }, f.services);
  assert.equal(f.task.state, 'waiting_user');
  bindBotUserInput(source, resolved, f.services);
  assert.equal(f.task.state, 'running');
  assert.equal(f.task.request, null);
  assert.deepEqual(f.records.find(r => r.name === 'answer')?.args.slice(3), ['Option B', 'user']);
  bindBotUserInput(source, resolved, f.services);
  assert.equal(f.records.filter(r => r.name === 'answer').length, 1);
});

test('a typed answer uses the durable id too; skipped and replayed cards cannot close a newer request', () => {
  const f = botFixture();
  f.setBinding({ ...f.main, role: 'task', task: f.task.ref });
  const source = { nodeId: 'main', ownerUserId: 'owner' };
  const ask: ChatStreamEvent = { event: 'user_input_request', data: {
    requestId: 3, interactionId: 'durable', questions: [{ question: 'Which plan?', options: [], multiSelect: false }],
  } };
  bindBotUserInput(source, ask, f.services);
  bindBotUserInput(source, { ...ask, data: { ...ask.data, interactionId: 'replayed-old' } }, f.services);
  assert.equal(f.task.request?.id, 'durable');
  bindBotUserInput(source, { event: 'user_input_resolved', data: {
    requestId: 3, interactionId: 'durable', answers: [{ question: 'Which plan?', answer: 'Use a third plan' }],
  } }, f.services);
  assert.equal(f.step.result, 'Use a third plan');
  bindBotUserInput(source, { event: 'user_input_resolved', data: {
    requestId: 3, interactionId: 'durable', answers: [], outcome: 'skipped',
  } }, f.services);
  assert.equal(f.step.result, 'Use a third plan');
});

test('ordinary chats, main chats and branches do not bind task cards', () => {
  const f = botFixture();
  const event: ChatStreamEvent = { event: 'user_input_request', data: {
    requestId: 1, interactionId: 'card', questions: [{ question: 'Pick', options: [], multiSelect: false }],
  } };
  for (const binding of [null, f.main, { ...f.main, role: 'branch' as const, task: f.task.ref }]) {
    f.setBinding(binding);
    bindBotUserInput({ nodeId: 'main', ownerUserId: 'owner' }, event, f.services);
  }
  assert.equal(f.records.some(r => r.name === 'wait' || r.name === 'transition'), false);
});

test('the live hub binds before broadcast, resolves once, and replay makes no service writes', async t => {
  const f = botFixture();
  f.setBinding({ ...f.main, role: 'task', task: f.task.ref });
  const original = { ...botServices };
  Object.assign(botServices, f.services);
  t.after(() => Object.assign(botServices, original));
  const hub = new ChatHub({
    workspaceIdForNode: () => 'ws',
    persistence: { begin: () => {}, checkpoint: () => {}, finalize: () => {} },
  });
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const shown = new Promise<void>(resolve => {
    hub.subscribe('main', { send(event) {
      if (event.event !== 'user_input_request') return;
      assert.equal(f.task.state, 'waiting_user');
      assert.equal(f.task.request?.id, event.data.interactionId);
      resolve();
    }, close() {} });
  });
  async function* events(): AsyncIterableIterator<NormalizedEvent> {
    yield { kind: 'user_input_request', requestId: 9, questions: [{ question: 'Choose a plan', options: [], multiSelect: false }] };
    await hold;
    yield { kind: 'turn_end', stopReason: 'end_turn' };
  }
  hub.startSelfTurn({ chatId: 'main', nodeId: 'main', ownerUserId: 'owner', events: events() });
  await shown;
  hub.resolveUserInput('main', 9, [{ question: 'Choose a plan', answer: 'Plan C' }], false);
  hub.resolveUserInput('main', 9, [{ question: 'Choose a plan', answer: 'Stale' }], false);
  assert.equal(f.step.result, 'Plan C');
  const writes = f.records.filter(record => ['wait', 'answer', 'transition'].includes(record.name)).length;
  hub.subscribe('main', { send() {}, close() {} });
  assert.equal(f.records.filter(record => ['wait', 'answer', 'transition'].includes(record.name)).length, writes);
  const ended = new Promise<void>(resolve => hub.subscribe('main', {
    send(event) { if (event.event === 'done') resolve(); }, close() {},
  }));
  release();
  await ended;
});
