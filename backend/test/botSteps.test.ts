import { test } from 'node:test';
import assert from 'node:assert/strict';
import { botFixtures, openTask } from './helpers/botFixtures';
import { botSteps } from '../src/services/bots/steps';
import { botTasks } from '../src/services/bots/tasks';
import { BotError } from '../src/services/bots/contract';
import { closeDb, initDb } from '../src/services/db';
import { botEvents } from '../src/services/bots/events';

botFixtures();
test('step limits count CJK and emoji as code points and reject without writes', async () => {
  const { ref } = await openTask();
  for (const text of ['字'.repeat(13), '😀'.repeat(13)]) {
    assert.throws(() => botSteps.start('alice', ref, { text, sourceKey: text }),
      e => e instanceof BotError && e.code === 'invalid' && e.message.includes('13'));
  }
  assert.deepEqual(botSteps.list('alice', ref), []);
  botSteps.start('alice', ref, { text: '😀'.repeat(12), sourceKey: 's' });
  assert.throws(() => botSteps.finish('alice', ref, { result: '字'.repeat(19), sourceKey: 'f' }), /19/);
  assert.equal(botSteps.list('alice', ref)[0]!.status, 'running');
  assert.equal(botSteps.finish('alice', ref, { result: '😀'.repeat(18), sourceKey: 'f' }).result, '😀'.repeat(18));
});
test('start retires only running work without inventing a result; durable keys dedupe start and finish', async () => {
  const { ref } = await openTask();
  const first = botSteps.start('alice', ref, { text: 'Read', sourceKey: 'start-1' });
  const second = botSteps.start('alice', ref, { text: 'Verify', sourceKey: 'start-2' });
  assert.deepEqual(botSteps.list('alice', ref).find(s => s.id === first.id), { ...first, status: 'done', closedBy: 'system', updatedAt: botSteps.list('alice', ref)[1]!.updatedAt });
  assert.equal(botSteps.list('alice', ref)[1]!.result, null);
  const finished = botSteps.finish('alice', ref, { result: 'Tests pass', sourceKey: 'finish-2' });
  closeDb(); initDb();
  assert.equal(botSteps.start('alice', ref, { text: 'Verify', sourceKey: 'start-2' }).id, second.id);
  assert.equal(botSteps.finish('alice', ref, { result: 'Tests pass', sourceKey: 'finish-2' }).id, finished.id);
  assert.equal(botSteps.list('alice', ref).length, 2);
  assert.throws(() => botSteps.finish('alice', ref, { result: 'No current', sourceKey: 'f3' }), /No running/);
});
test('answers target only the exact waiting request and stale answers publish nothing', async () => {
  const { ref } = await openTask();
  assert.equal(botSteps.waitOn('alice', ref, 'no-step'), null);
  const s = botSteps.start('alice', ref, { text: 'Choose', sourceKey: 's' });
  const before = botTasks.get('alice', ref)!.updatedAt;
  botSteps.waitOn('alice', ref, 'request-1');
  assert.ok(botTasks.get('alice', ref)!.updatedAt > before);
  assert.throws(() => botSteps.start('alice', ref, { text: 'Next', sourceKey: 's2' }), /pending request/);
  let events = 0;
  const off = botEvents.subscribe('alice', () => { events++; });
  try {
    assert.equal(botSteps.answer('alice', ref, 'old-request', 'Wrong', 'user'), null);
    assert.equal(events, 0);
    const answered = botSteps.answer('alice', ref, 'request-1', '😀'.repeat(25), 'user')!;
    assert.equal(answered.id, s.id); assert.equal(answered.result, '😀'.repeat(18)); assert.equal(answered.closedBy, 'user');
    assert.equal(events, 1);
    assert.equal(botSteps.answer('alice', ref, 'request-1', 'Again', 'bot'), null);
    assert.equal(events, 1);
    const next = botSteps.start('alice', ref, { text: 'Next', sourceKey: 'next' });
    assert.equal(botSteps.waitOn('alice', ref, 'request-1')!.id, s.id);
    assert.equal(botSteps.list('alice', ref).find(item => item.id === next.id)!.status, 'running');
  } finally { off(); }
});
test('handoff results are done milestones, source-key deduped and owner scoped', async () => {
  const { ref } = await openTask();
  const input = { text: 'Review', result: 'No issues', sourceKey: 'handoff-1' };
  const s = botSteps.recordHandoffResult('alice', ref, input);
  assert.equal(s.status, 'done'); assert.equal(s.closedBy, 'system');
  assert.equal(botSteps.recordHandoffResult('alice', ref, input).id, s.id);
  assert.throws(() => botSteps.list('bob', ref), /Task not found/);
  assert.throws(() => botSteps.start('alice', { ...ref, workspaceId: 'other' }, { text: 'Bad', sourceKey: 'bad' }), /Task not found/);
});
