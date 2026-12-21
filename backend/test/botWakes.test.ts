import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { botFixtures, openTask } from './helpers/botFixtures';
import { getDb, runInTransaction } from '../src/services/db';
import { botLedger } from '../src/services/bots/ledger';
import { botTasks } from '../src/services/bots/tasks';
import { botSteps } from '../src/services/bots/steps';
import { botWakes, createBotWakeSource, installBotLedgerWakes } from '../src/services/bots/wakes';
import { botModeFeature } from '../src/services/bots/featureGate';
import { listPendingWakes, settleWake } from '../src/services/wakes/wakeStore';
import { prepareBotTurnContext } from '../src/agents/botTurnContext';
import { bindBotUserInput, recordBotPermissionAnswer } from '../src/agents/botUserInput';
import { saveMessage } from '../src/services/repository/messages';
import type { BotTaskRef } from 'michi-shared';

botFixtures();
let removeHook: () => void;
beforeEach(() => { removeHook = installBotLedgerWakes(); });
afterEach(() => { removeHook(); });
const wakes = () => listPendingWakes(Number.MAX_SAFE_INTEGER, null, 100);
function done(ref: BotTaskRef, text = 'Built abc123') {
  botSteps.start('alice', ref, { text: 'Verify', sourceKey: `start:${text}` });
  botSteps.finish('alice', ref, { result: 'Checks pass', sourceKey: `finish:${text}` });
  return botTasks.markDone('alice', ref, { result: text, by: 'bot' });
}

test('ledger, wake and source reason roll back together; scheduling happens after commit', async () => {
  const task = await openTask();
  const scheduled: string[] = [];
  createBotWakeSource(id => scheduled.push(id));
  assert.throws(() => runInTransaction(() => {
    botTasks.transition('alice', task.ref, { state: 'failed', error: 'Abort this write', by: 'system' });
    assert.equal(wakes().length, 1);
    assert.deepEqual(scheduled, []);
    throw new Error('rollback');
  }), /rollback/);
  assert.equal(botTasks.get('alice', task.ref)!.state, 'running');
  assert.equal(wakes().length, 0);
  assert.equal((getDb().prepare('SELECT count(*) n FROM bot_wake_reasons').get() as { n: number }).n, 0);
  botTasks.transition('alice', task.ref, { state: 'failed', error: 'Real failure', by: 'system' });
  assert.equal(scheduled.length, 1);
});

test('one model-only wake combines full done/failure results once and excludes user branches and steps', async () => {
  const first = await openTask('one'), second = await openTask('two');
  getDb().prepare("INSERT INTO nodes(id,workspace_id,bot_id,parent_node_id,kind,created_at) VALUES('user-branch','ws','builder',?,'chat',1)")
    .run(first.sessionNodeId);
  botLedger.append('alice', { botId: 'builder', workspaceId: 'ws', kind: 'done', text: 'SECRET BRANCH',
    eventKey: 'branch', nodeId: 'user-branch', task: first.ref });
  done(first.ref, 'Built abc123');
  botTasks.transition('alice', second.ref, { state: 'failed', error: 'Test server unavailable', by: 'system' });
  assert.equal(wakes().length, 1);
  const wake = wakes()[0]!, source = createBotWakeSource();
  const rendered = await source.render(wake);
  assert.ok('text' in rendered);
  const header = prepareBotTurnContext({ nodeId: 'builder-main', ownerUserId: 'alice', turnId: wake.id })!;
  const prompt = `${rendered.text}\n${header.text}`;
  assert.equal(prompt.split('Built abc123').length - 1, 1);
  assert.equal(prompt.split('Test server unavailable').length - 1, 1);
  assert.doesNotMatch(prompt, /SECRET BRANCH|Checks pass/);
  assert.equal(rendered.displayText, '');
  assert.match(prompt, /Next action:/);
  header.delivered();
  settleWake(wake.id, 'withdrawn', 'test delivery');
  // Replay the terminal transition and the wake's event key.
  botTasks.markDone('alice', first.ref, { result: 'Built abc123', by: 'bot' });
  assert.equal(wakes().length, 0);
});

test('replay of a terminal event owes no second wake even after the outbox row settles', async () => {
  const task = await openTask();
  botTasks.transition('alice', task.ref, { state: 'failed', error: 'Failed once', by: 'system' });
  const wake = wakes()[0]!;
  const reason = getDb().prepare('SELECT input FROM bot_wake_reasons WHERE wake_id=?').get(wake.id) as { input: string };
  settleWake(wake.id, 'withdrawn', 'test');
  botTasks.transition('alice', task.ref, { state: 'failed', error: 'Failed once', by: 'system' });
  botWakes.owe('alice', 'builder', JSON.parse(reason.input));
  assert.equal(wakes().length, 0);
});

test('reasons arriving while queued join the same wake and are refreshed at its actual start', async () => {
  const first = await openTask('queued-one'), second = await openTask('queued-two');
  done(first.ref, 'First result');
  const source = createBotWakeSource(), wake = wakes()[0]!;
  const initial = await source.render(wake);
  assert.ok('text' in initial);
  botTasks.transition('alice', second.ref, { state: 'failed', error: 'Second result', by: 'system' });
  assert.equal(wakes().length, 1);
  const refreshed = initial.prepareAtStart!();
  assert.ok('text' in refreshed);
  assert.match(refreshed.text, /First result/);
  assert.match(refreshed.text, /Second result/);
  const third = await openTask('after-start');
  done(third.ref, 'Third result');
  assert.equal(wakes().length, 2, 'after admission a new event belongs to the next turn');
});

test('needs_bot wakes; resolved reasons withdraw; user messages, choices and approvals never wake', async () => {
  const task = await openTask();
  const source = { nodeId: task.sessionNodeId, ownerUserId: 'alice' };
  for (let i = 0; i < 2; i++) saveMessage({ id: 'message', node_id: task.sessionNodeId, role: 'user', content: 'Only local files',
    seq: 0, created_at: 1 }, 'alice');
  bindBotUserInput(source, { event: 'user_input_request', data: {
    requestId: 1, interactionId: 'question', questions: [{ question: 'Choose', options: [], multiSelect: false }],
  } });
  bindBotUserInput(source, { event: 'user_input_resolved', data: {
    requestId: 1, interactionId: 'question', answers: [{ question: 'Choose', answer: 'A' }],
  } });
  for (let i = 0; i < 2; i++) recordBotPermissionAnswer(source, { turnId: 'turn', requestId: 2, allowed: true, text: 'Allow once' });
  assert.equal(wakes().length, 0);
  const lines = botLedger.page('alice', 'builder', 'builder', {}).lines;
  for (const kind of ['user_said', 'chose', 'approved']) assert.equal(lines.filter(line => line.kind === kind).length, 1);
  assert.equal(lines.find(line => line.kind === 'user_said')?.messageId, 'message');
  botTasks.transition('alice', task.ref, { state: 'asking_bot', by: 'system',
    request: { id: 'approval', kind: 'approval', short: 'Review command', since: 1 } });
  const wake = wakes()[0]!;
  assert.equal(createBotWakeSource().stillWanted(wake), null);
  botTasks.markDone('alice', task.ref, { result: null, by: 'user' });
  assert.deepEqual(createBotWakeSource().stillWanted(wake), { state: 'withdrawn', detail: 'bot_reasons_resolved' });
});

test('handoff done and failure return only to reply_to, recording one requesting-task step', async () => {
  const parent = await openTask('parent');
  const child = await botTasks.openTask('alice', {
    botId: 'reviewer', title: 'Review', goal: 'Review patch', origin: 'handoff', requesterBotId: 'builder',
    replyTo: { botId: 'builder', nodeId: parent.sessionNodeId, task: parent.ref }, operationId: 'handoff',
  });
  done(child.ref, 'Reviewed abc123');
  botTasks.markDone('alice', child.ref, { result: 'Reviewed abc123', by: 'bot' });
  assert.deepEqual(wakes().map(wake => wake.targetNodeId), [parent.sessionNodeId]);
  assert.equal(botSteps.list('alice', parent.ref).filter(step => step.result === 'Reviewed abc123').length, 1);
  const header = prepareBotTurnContext({ nodeId: 'reviewer-main', ownerUserId: 'alice' })!;
  assert.doesNotMatch(header.text, /Reviewed abc123/);
  const failed = await botTasks.openTask('alice', {
    botId: 'reviewer', title: 'Review again', goal: 'Review', origin: 'handoff', requesterBotId: 'builder',
    replyTo: { botId: 'builder', nodeId: 'builder-main', task: null }, operationId: 'failed-handoff',
  });
  botTasks.transition('alice', failed.ref, { state: 'failed', error: 'Cannot read patch', by: 'system' });
  assert.deepEqual(wakes().map(wake => wake.targetNodeId).sort(), ['builder-main', parent.sessionNodeId].sort());
  assert.equal(botLedger.page('alice', 'builder', 'builder', {}).lines.filter(line => line.kind === 'handed_out').length, 2);
  assert.equal(botLedger.page('alice', 'reviewer', 'reviewer', {}).lines.filter(line => line.kind === 'handed_in').length, 2);
});

test('Bot wakes are parked while Settings › Experimental › Bots is off', () => {
  const source = createBotWakeSource();
  botModeFeature.apply(null);
  assert.equal(source.enabled(), false);
  try {
    assert.equal(botModeFeature.apply({ enableBotMode: true }), true);
    assert.equal(source.enabled(), true);
  } finally {
    botModeFeature.apply(null);
  }
});
