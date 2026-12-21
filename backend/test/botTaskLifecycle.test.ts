import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createDurableTurn } from 'michi-shared';
import { botFixtures, openTask } from './helpers/botFixtures';
import { botTasks } from '../src/services/bots/tasks';
import { botSteps } from '../src/services/bots/steps';
import { botLedger } from '../src/services/bots/ledger';
import { botNodes } from '../src/services/bots/registry';
import { beginTurn } from '../src/services/repository/turns';
import { beginBotTaskTurn, failBotTaskTurn } from '../src/services/bots/taskLifecycle';
import { runBotTool } from '../src/agents/botTools';
import { installBotLedgerWakes } from '../src/services/bots/wakes';
import { listPendingWakes } from '../src/services/wakes/wakeStore';

botFixtures();
let off: () => void;
beforeEach(() => { off = installBotLedgerWakes(); });
afterEach(() => { off(); });
const pending = () => listPendingWakes(Number.MAX_SAFE_INTEGER, null, 100);
function human(nodeId: string, id: string, at = 1) {
  const snapshot = createDurableTurn({ turnId: id, assistantId: `assistant-${id}`, nodeId, workspaceId: 'ws',
    displayUserText: 'Continue this task', selfInitiated: false, keepUserMessage: true, startedAt: at });
  assert.equal(beginBotTaskTurn(snapshot, () => { beginTurn(snapshot); }), true);
}

test('a new human message resumes stopped/idle work in place; done stays done and only records the message', async () => {
  const task = await openTask();
  botSteps.start('alice', task.ref, { text: 'Old episode', sourceKey: 'old' });
  botSteps.finish('alice', task.ref, { result: 'Old result', sourceKey: 'old-finish' });
  botTasks.stop('alice', task.ref);
  human(task.sessionNodeId, 'resume');
  assert.equal(botTasks.get('alice', task.ref)!.state, 'running');
  assert.throws(() => botTasks.markDone('alice', task.ref, { result: 'Wrong old result', by: 'bot' }), /this work episode/);
  botSteps.start('alice', task.ref, { text: 'New episode', sourceKey: 'new' });
  botSteps.finish('alice', task.ref, { result: 'New result', sourceKey: 'new-finish' });
  botTasks.markDone('alice', task.ref, { result: 'New result', by: 'bot' });
  const count = pending().length;
  human(task.sessionNodeId, 'after-done', 2);
  assert.equal(botTasks.get('alice', task.ref)!.state, 'done');
  assert.equal(pending().length, count);
  assert.equal(botLedger.page('alice', 'builder', 'builder', {}).lines.filter(line => line.kind === 'user_said').length, 2);
  const idle = await botTasks.openTask('alice', { botId: 'builder', title: 'Idle', goal: '', origin: 'user', operationId: 'idle' });
  human(idle.sessionNodeId, 'start-idle');
  assert.equal(botTasks.get('alice', idle.ref)!.state, 'running');
});

test('say_to_task refuses done and resumes stopped before delivery; failed opening turn wakes once', async () => {
  const task = await openTask();
  const caller = { ...botNodes.bindingForNode('builder-main', 'alice')!, turnId: 'caller' };
  botTasks.markDone('alice', task.ref, { result: null, by: 'user' });
  const refused = await runBotTool('say_to_task', caller, { task_id: task.ref.rowId, text: 'Again' }, { toolCallId: 'say', messaging: null });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /done.*[Oo]pen a new task/);
  const stopped = await openTask('stopped');
  botTasks.stop('alice', stopped.ref);
  const failed = await runBotTool('say_to_task', caller, { task_id: stopped.ref.rowId, text: 'Again' },
    { toolCallId: 'resume-failure', messaging: null });
  assert.equal(failed.isError, true);
  assert.equal(botTasks.get('alice', stopped.ref)!.state, 'failed');
  assert.equal(pending().length, 1);
  const opened = await runBotTool('open_task', caller, { title: 'New task', goal: 'Do it', new_work: true },
    { toolCallId: 'open-failure', messaging: null });
  assert.equal(opened.isError, true);
  assert.equal(botTasks.listForBot('alice', 'builder').tasks.find(row => row.title === 'New task')?.state, 'failed');
  assert.equal(pending().length, 1, 'both errors are batched in one wake');
});

test('a runtime error leaves its running step unfinished, clips the error, and owes one failure wake', async () => {
  const task = await openTask();
  human(task.sessionNodeId, 'runtime');
  botSteps.start('alice', task.ref, { text: 'Working', sourceKey: 'step' });
  const error = { nodeId: task.sessionNodeId, turnId: 'runtime', ownerUserId: 'alice',
    outcome: 'error' as const, stopReason: null, error: '😀'.repeat(601) };
  failBotTaskTurn(error);
  failBotTaskTurn(error);
  const failed = botTasks.get('alice', task.ref)!;
  assert.equal(failed.state, 'failed');
  assert.equal(Array.from(failed.error!).length, 600);
  assert.equal(failed.steps[0]!.status, 'running');
  assert.equal(failed.steps[0]!.result, null);
  assert.equal(pending().length, 1);
});

test('cancellation, user Done and an older turn cannot fail a new episode', async () => {
  const task = await openTask();
  human(task.sessionNodeId, 'old', 1);
  const event = { nodeId: task.sessionNodeId, turnId: 'old', ownerUserId: 'alice', stopReason: null, error: 'late',
    outcome: 'error' as const };
  failBotTaskTurn({ ...event, outcome: 'cancelled', stopReason: 'cancelled' });
  assert.equal(botTasks.get('alice', task.ref)!.state, 'running');
  human(task.sessionNodeId, 'new', 2);
  failBotTaskTurn(event);
  assert.equal(botTasks.get('alice', task.ref)!.state, 'running');
  botTasks.markDone('alice', task.ref, { result: null, by: 'user' });
  failBotTaskTurn({ ...event, turnId: 'new' });
  assert.equal(botTasks.get('alice', task.ref)!.state, 'done');
  assert.equal(pending().length, 0);
});
