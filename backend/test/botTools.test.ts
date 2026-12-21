import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BOT_TOOL, parseBotReceiptOutput } from 'michi-shared';
import { BotError, type BotCaller } from '../src/services/bots/contract';
import { BOT_TOOLS, BOT_TOOLS_READY, runBotTool } from '../src/agents/botTools';
import { recordTypedText, releaseTypedText } from '../src/services/memory/typedText';
import { runPageTool } from '../src/agents/pageTools';
import { botFixture } from './helpers/botTools';

test('open_task guards the latest human message and new_work overrides it', async t => {
  const f = botFixture();
  recordTypedText('main', 'turn', 'Please FIX KEYBOARD, and improve its focus.');
  t.after(() => releaseTypedText('main', 'turn'));
  const args = { title: 'Focus', goal: 'Improve focus' };
  const ctx = { toolCallId: 'call', messaging: f.messaging };
  const refused = await runBotTool(BOT_TOOL.openTask, f.main, args, ctx, f.services);
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /say_to_task.*task_id "task"/);
  assert.equal(f.records.some(r => r.name === 'open'), false);
  const opened = await runBotTool(BOT_TOOL.openTask, f.main, { ...args, new_work: true }, ctx, f.services);
  assert.deepEqual(parseBotReceiptOutput(opened.content[0].text), {
    task: f.task.ref, botId: 'bot', sessionNodeId: 'task-node', title: 'Fix keyboard',
  });
  const call = f.records.find(r => r.name === 'open')!;
  assert.equal((call.args[1] as { origin: string }).origin, 'bot');
  // The dispatching turn comes from the session's binding, never from the tool's arguments.
  assert.deepEqual((call.args[1] as { dispatchedFrom: unknown }).dispatchedFrom, { nodeId: 'main', turnId: 'turn' });
  assert.deepEqual(f.records.find(r => r.name === 'ensure')?.args, [{
    ownerUserId: 'owner', workspaceId: 'ws', nodeId: 'task-node',
  }]);
  assert.equal((f.records.find(r => r.name === 'turn')?.args[0] as { text: string }).text, 'Improve focus');
  assert.ok(f.records.findIndex(r => r.name === 'turn') < f.records.findIndex(r => r.name === 'release'));
});

test('only the latest human message is matched; retries reuse operation and target turn ids', async t => {
  const f = botFixture();
  recordTypedText('main', 'turn', 'Fix keyboard');
  recordTypedText('main', 'turn', 'Separate job: investigate sync');
  t.after(() => releaseTypedText('main', 'turn'));
  for (let retry = 0; retry < 2; retry++) {
    const result = await runBotTool('open_task', f.main, { title: 'Sync', goal: 'Investigate sync' },
      { toolCallId: 'same-call', messaging: f.messaging }, f.services);
    assert.equal(result.isError, undefined);
  }
  const ids = f.records.filter(r => r.name === 'open').map(r => (r.args[1] as { operationId: string }).operationId);
  assert.equal(ids.length, 2);
  assert.equal(ids[0], ids[1]);
  assert.deepEqual(f.records.filter(r => r.name === 'turn').map(r => (r.args[0] as { turnId: string }).turnId), ids);
});

test('say_to_task addresses only this Bot’s row and restores its session without a wake', async () => {
  const f = botFixture();
  const ctx = { toolCallId: 'say', messaging: f.messaging };
  const denied = await runBotTool('say_to_task', f.main, { task_id: 'other', text: 'Work' }, ctx, f.services);
  assert.equal(denied.isError, true);
  assert.equal(f.records.some(r => r.name === 'turn'), false);
  const sent = await runBotTool('say_to_task', f.main, { task_id: 'task', text: 'Only mobile' }, ctx, f.services);
  assert.ok(parseBotReceiptOutput(sent.content[0].text));
  const turn = f.records.find(r => r.name === 'turn')!.args[0] as Record<string, unknown>;
  assert.equal(turn.nodeId, 'task-node');
  assert.equal(turn.text, 'Only mobile');
  assert.equal(turn.wake, undefined);
});

test('wrong layers, unbound nodes and reserved tools are refused at dispatch', async () => {
  const f = botFixture(), task = { ...f.main, role: 'task' as const, task: f.task.ref };
  const attempts: Array<[string, BotCaller | null]> = [
    ['step_start', f.main], ['open_task', task], ['mark_done', null],
    ['read_ledger', { ...task, role: 'branch' as const }],
    ...BOT_TOOLS.filter(tool => !BOT_TOOLS_READY.has(tool.name)).map(tool => [tool.name, f.main] as [string, BotCaller]),
  ];
  for (const [name, caller] of attempts) {
    const result = await runBotTool(name, caller, {}, { toolCallId: 'call' }, f.services);
    assert.equal(result.isError, true, String(name));
    assert.match(result.content[0].text, /not available/);
  }
  assert.deepEqual(f.records, []);
});

test('step writes use the bound task, and limit and completion gate errors remain actionable text', async () => {
  const f = botFixture(), caller = { ...f.main, role: 'task' as const, task: f.task.ref };
  const ctx = { toolCallId: 'call' };
  await runBotTool('step_start', caller, { text: 'Check', task_id: 'forged' }, ctx, f.services);
  assert.deepEqual(f.records.find(r => r.name === 'start')?.args.slice(0, 2), ['owner', f.task.ref]);
  for (const name of ['step_start', 'step_finish', 'mark_done']) {
    const message = name === 'mark_done' ? 'No finished steps yet. Use step_start / step_finish.' : 'result too long (19 > 18)';
    const fail = () => { throw new BotError('invalid', message); };
    f.services.steps.start = fail;
    f.services.steps.finish = fail;
    f.services.tasks.markDone = fail;
    const result = await runBotTool(name, caller, { text: 'Check', result: 'Done' }, ctx, f.services);
    assert.equal(result.isError, true);
    assert.equal(result.content[0].text, message);
  }
});

test('read_ledger resolves a name, passes the bound reader, formats lines and returns forbidden text', async () => {
  const f = botFixture();
  f.services.registry = { ...f.services.registry, get: () => null, findByName: () => ({ id: 'reviewer' }) as never };
  f.services.ledger = { ...f.services.ledger, page(owner, reader, source, input) {
    assert.deepEqual([owner, reader, source, input], ['owner', 'bot', 'reviewer', { before: 15, limit: 2 }]);
    return { cursorSeq: 0, nextBefore: null, lines: [{
      seq: 12, id: 'L12', botId: source, workspaceId: 'ws', kind: 'done', text: 'Tests passed',
      nodeId: null, task: null, messageId: null, requestId: null, at: new Date(2026, 11, 18, 10, 31).getTime(),
    }, {
      seq: 11, id: 'L11', botId: source, workspaceId: 'ws', kind: 'user_said', text: 'Phone only',
      nodeId: null, task: null, messageId: null, requestId: null, at: new Date(2026, 11, 18, 10, 30).getTime(),
    }] };
  } };
  const output = await runBotTool('read_ledger', f.main, { bot: 'Reviewer', before: 15, limit: 2 }, {}, f.services);
  // The user's line is "User" to the Bot reading it: the inspector's "You" would name the reader.
  assert.equal(output.content[0].text, '[L12] 10:31 ✓ Tests passed\n[L11] 10:30 User Phone only');
  f.services.ledger.page = () => { throw new BotError('forbidden', 'You cannot read this Bot’s ledger.'); };
  const denied = await runBotTool('read_ledger', f.main, {}, {}, f.services);
  assert.equal(denied.isError, true);
  assert.equal(denied.content[0].text, 'You cannot read this Bot’s ledger.');
});

test('list_tasks uses only the Bot’s own tasks and the shared current-step selector', () => {
  const f = botFixture();
  f.task.steps = [f.step, { ...f.step, id: 'new', seq: 2, text: 'Verify' }];
  const result = runPageTool('list_tasks', {
    ownerUserId: 'owner', workspaceId: 'ws', nodeId: 'main', ownerKind: 'chat_node',
  }, { workspaceIds: ['forged'], bot: 'other' }, f.services);
  assert.equal(result.isError, undefined);
  const output = JSON.parse(result.content[0].text);
  assert.equal(output.items.length, 1);
  assert.equal(output.items[0].state, 'running');
  assert.equal(output.items[0].currentStep.text, 'Verify');
  assert.equal(output.items[0].request, null);
  assert.deepEqual(f.records.find(r => r.name === 'list')?.args, ['owner', 'bot']);
});
