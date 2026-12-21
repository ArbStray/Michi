import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BotCaller } from '../src/services/bots/contract';
import type { BotPermissionTier, PermissionOption } from 'michi-shared';
import { botServices } from '../src/services/bots';
import { BotApprovalService, permissionInteractionId, type BotApprovalAnswerPort } from '../src/services/bots/approvals';
import { getDb, runInTransaction } from '../src/services/db';
import { oweWake, settleWake } from '../src/services/wakes/wakeStore';
import { botFixtures, openTask } from './helpers/botFixtures';
import { answerSessionPermission, type ChatInteractionAnswers } from '../src/services/chatPermissionAnswers';
import type { AgentSession } from '../src/agents/types';
import { bindBotApproval } from '../src/agents/botApprovalEvents';
import { runBotTool } from '../src/agents/botTools';
import { botApprovalAnswers } from '../src/services/bots/approvalAnswers';
import { chatHub } from '../src/agents/chatHub';
import { permissionRequestEvent } from 'michi-runtime/internal/core/approvals';
import { toChatStreamEvent } from '../src/routes/chatStreamEvents';
import { parseChatStreamEvent } from 'michi-shared';
import { stamp, type TurnLog } from '../src/agents/chatTurnLog';

botFixtures();
const options: PermissionOption[] = [
  { optionId: 'no', name: 'Deny', kind: 'reject_once' },
  { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'forever', name: 'Always', kind: 'allow_always' },
  { optionId: 'session', name: 'Trust', kind: 'allow_session' },
];
const count = () => (getDb().prepare('SELECT COUNT(*) AS n FROM bot_approval_reviews').get() as { n: number }).n;

async function setup(tier: BotPermissionTier = 'ask', command = 'npm test', failWake = false) {
  const task = await openTask();
  getDb().prepare('UPDATE bots SET permission_tier=? WHERE id=?').run(tier, task.botId);
  botServices.steps.start('alice', task.ref, { text: 'Test', sourceKey: 'test-step' });
  const caller: BotCaller = {
    ownerUserId: 'alice', workspaceId: 'ws', botId: task.botId, nodeId: task.sessionNodeId,
    turnId: 'worker-1', role: 'task', task: task.ref,
  };
  const main: BotCaller = { ...caller, nodeId: 'builder-main', turnId: 'review-1', role: 'main', task: null };
  const id = permissionInteractionId('worker-1', 17);
  const service = new BotApprovalService(botServices, { owe(owner, botId, input) {
    assert.equal(count(), 1, 'review exists before the wake is owed');
    assert.equal(botServices.tasks.get(owner, task.ref)?.state, 'asking_bot');
    assert.deepEqual(input, { key: `approval:${id}`, reason: 'approval', task: task.ref, requestId: id });
    assert.equal(botId, 'builder');
    oweWake({ id: 'review-wake', ownerUserId: owner, workspaceId: 'ws', targetNodeId: 'builder-main',
      sourceKind: 'peer_reply', sourceRef: input.key, callerTurnId: null });
    if (failWake) throw new Error('wake failed');
  } });
  const capture = (newId = id, turnId = 'worker-1') => service.capture(caller, {
    id: newId, turnId, requestId: 17, channel: 'permission',
    action: { toolName: 'bash', input: { command, cwd: '/work' }, command, cwd: '/work' }, options,
  });
  let live: { requestId: number; turnId: string; options: PermissionOption[] } | null =
    { requestId: 17, turnId: 'worker-1', options };
  const answered: string[] = [];
  const session = { id: task.sessionNodeId, respondToPermission: (_id: number, option: string) => answered.push(option) } as unknown as AgentSession;
  const hub = {
    getPendingPermission: () => live, resolvePermission: () => { live = null; },
  } as unknown as ChatInteractionAnswers;
  const port: BotApprovalAnswerPort = {
    pending: item => live?.turnId === item.turnId && live.requestId === item.requestId,
    answer: (item, optionId) => answerSessionPermission(session,
      optionId === null ? { requestId: item.requestId, cancel: true } : { requestId: item.requestId, optionId }, hub,
      { turnId: item.turnId, interactionId: item.id }),
  };
  return { task, caller, main, id, capture, service, answered, session, hub, port,
    setLive: (value: typeof live) => { live = value; } };
}

test('review, task projection, step and wake are captured in one transaction and roll back together', async () => {
  const f = await setup('ask', 'npm test', true);
  assert.throws(f.capture, /wake failed/);
  assert.equal(count(), 0);
  assert.equal(getDb().prepare("SELECT 1 FROM wakes WHERE id='review-wake'").get(), undefined);
  assert.equal(botServices.tasks.get('alice', f.task.ref)?.state, 'running');
  assert.equal(botServices.steps.list('alice', f.task.ref)[0].status, 'running');
});

test('a captured approval is In progress until the Bot recommends; one task card retains exact action and reason', async () => {
  const f = await setup();
  f.capture();
  assert.equal(botServices.tasks.get('alice', f.task.ref)?.status, 'doing');
  f.service.judge(f.main, f.id, 'recommend_allow', 'This is the test command.', f.port);
  const task = botServices.tasks.get('alice', f.task.ref)!;
  assert.equal(task.state, 'waiting_user');
  assert.equal(task.status, 'waiting');
  assert.deepEqual(task.request?.approval, {
    command: 'npm test', cwd: '/work', recommendation: 'recommend_allow', reason: 'This is the test command.',
  });
  assert.deepEqual(f.answered, []);
  const stored = f.service.get('alice', f.id)!;
  assert.deepEqual(stored.options, options);
  assert.equal(stored.turnId, 'worker-1');
  assert.equal(stored.tier, 'ask');
  assert.equal(stored.consequence.consequence, 'local');
});

test('block answers the original reject-once option and clears its waiting step', async () => {
  const f = await setup();
  f.capture();
  f.service.judge(f.main, f.id, 'block', 'Do not run this.', f.port);
  assert.deepEqual(f.answered, ['no']);
  assert.equal(botServices.tasks.get('alice', f.task.ref)?.state, 'running');
  assert.equal(botServices.steps.list('alice', f.task.ref)[0].closedBy, 'bot');
});

for (const tier of ['ask', 'approve_for_me', 'trust', 'yolo'] as const) {
  test(`${tier}: local test approval respects the tier and uses only allow_once`, async () => {
    const f = await setup(tier);
    f.capture();
    if (tier === 'ask') assert.throws(() => f.service.judge(f.main, f.id, 'approve', 'Local test.', f.port), { code: 'forbidden' });
    else f.service.judge(f.main, f.id, 'approve', 'Local test.', f.port);
    assert.deepEqual(f.answered, tier === 'ask' ? [] : ['once']);
  });
  test(`${tier}: egress never accepts approve`, async () => {
    const f = await setup(tier, 'git push');
    f.capture();
    assert.equal(f.service.get('alice', f.id)?.egress, true);
    assert.throws(() => f.service.judge(f.main, f.id, 'approve', 'Ship it.', f.port), { code: 'forbidden' });
    assert.deepEqual(f.answered, []);
    f.service.judge(f.main, f.id, 'recommend_deny', 'Do not push yet.', f.port);
    assert.equal(botServices.tasks.get('alice', f.task.ref)?.state, 'waiting_user');
  });
}

test('Approve for me refuses an unproven destructive local action', async () => {
  const f = await setup('approve_for_me', 'rm -rf build');
  f.capture();
  assert.throws(() => f.service.judge(f.main, f.id, 'approve', 'Clean up.', f.port), { code: 'forbidden' });
  assert.deepEqual(f.answered, []);
});

test('changing settings cannot raise the captured tier, and a later reduction also applies', async () => {
  const f = await setup('ask');
  f.capture();
  getDb().prepare("UPDATE bots SET permission_tier='yolo' WHERE id='builder'").run();
  assert.throws(() => f.service.judge(f.main, f.id, 'approve', 'Test.', f.port), { code: 'forbidden' });
});

test('lowering the live tier prevents approval from a previously trusted review', async () => {
  const f = await setup('trust');
  f.capture();
  getDb().prepare("UPDATE bots SET permission_tier='ask' WHERE id='builder'").run();
  assert.throws(() => f.service.judge(f.main, f.id, 'approve', 'Test.', f.port), { code: 'forbidden' });
});

test('native permission metadata survives mapping and parsing, then captures before display', async () => {
  const f = await setup('trust');
  const native = permissionRequestEvent({ requestId: 17, toolName: 'bash', input: { command: 'git push', cwd: '/repo' }, options });
  const wire = toChatStreamEvent(native);
  const parsed = parseChatStreamEvent(wire.event, JSON.stringify(wire.data))!;
  bindBotApproval({ nodeId: f.task.sessionNodeId, ownerUserId: 'alice', turnId: 'worker-1' }, parsed, f.service);
  const review = f.service.get('alice', f.id)!;
  assert.equal(review.action.command, 'git push');
  assert.equal(review.action.cwd, '/repo');
  assert.equal(review.egress, true);
  assert.equal(botServices.tasks.get('alice', f.task.ref)?.state, 'asking_bot');
});

test('a replaced live turn or missing request is a conflict and never approves the replacement', async () => {
  const f = await setup('trust');
  f.capture();
  f.setLive({ requestId: 17, turnId: 'worker-2', options });
  assert.throws(() => f.service.judge(f.main, f.id, 'approve', 'Test.', f.port), { code: 'conflict' });
  f.setLive(null);
  assert.throws(() => f.service.judge(f.main, f.id, 'approve', 'Test.', f.port), { code: 'conflict' });
  assert.deepEqual(f.answered, []);
});

test('a replaced task card conflicts even while the old runtime request remains', async () => {
  const f = await setup('trust');
  f.capture();
  botServices.tasks.transition('alice', f.task.ref, { state: 'asking_bot', by: 'system',
    request: { id: 'replacement', kind: 'approval', short: 'New request', since: Date.now() } });
  assert.throws(() => f.service.judge(f.main, f.id, 'approve', 'Test.', f.port), { code: 'conflict' });
  assert.deepEqual(f.answered, []);
});

test('the person can answer during Bot review and their answer wins over a later verdict', async () => {
  const f = await setup('trust');
  f.capture();
  assert.equal(answerSessionPermission(f.session, { requestId: 17, optionId: 'no' }, f.hub).ok, true);
  assert.equal(f.service.get('alice', f.id)?.state, 'answered');
  assert.throws(() => f.service.judge(f.main, f.id, 'approve', 'Late.', f.port), { code: 'conflict' });
  assert.deepEqual(f.answered, ['no']);
});

test('reviewing turn ends without a verdict: waiting_user, with no invented recommendation', async () => {
  const f = await setup();
  f.capture();
  f.service.claim('alice', [f.id], 'review-1');
  f.service.turnEnded('alice', 'builder-main', 'old-review');
  assert.equal(botServices.tasks.get('alice', f.task.ref)?.state, 'asking_bot');
  f.service.turnEnded('alice', 'builder-main', 'review-1');
  const task = botServices.tasks.get('alice', f.task.ref)!;
  assert.equal(task.state, 'waiting_user');
  assert.deepEqual(task.request?.approval, { command: 'npm test', cwd: '/work' });
});

test('undeliverable wake falls back atomically; an unrelated wake cannot do so', async () => {
  const f = await setup();
  f.capture();
  f.service.wakeUndeliverable('unrelated');
  assert.equal(botServices.tasks.get('alice', f.task.ref)?.state, 'asking_bot');
  assert.throws(() => runInTransaction(() => {
    settleWake('review-wake', 'undeliverable', 'Bot is unavailable');
    throw new Error('rollback');
  }), /rollback/);
  assert.equal(botServices.tasks.get('alice', f.task.ref)?.state, 'asking_bot');
  settleWake('review-wake', 'undeliverable', 'Bot is unavailable');
  assert.equal(botServices.tasks.get('alice', f.task.ref)?.state, 'waiting_user');
});

test('worker turn ending invalidates its approval without touching a newer request', async () => {
  const f = await setup('trust');
  f.capture();
  f.service.turnEnded('alice', f.task.sessionNodeId, 'worker-1');
  assert.equal(f.service.get('alice', f.id)?.state, 'stale');
  assert.throws(() => f.service.judge(f.main, f.id, 'approve', 'Late.', f.port), { code: 'conflict' });
  assert.deepEqual(f.answered, []);
});

test('another Bot, another owner, and a task-layer judge are refused', async () => {
  const f = await setup('trust');
  f.capture();
  for (const caller of [{ ...f.main, botId: 'reviewer', nodeId: 'reviewer-main' }, { ...f.main, ownerUserId: 'bob' }]) {
    assert.throws(() => f.service.judge(caller, f.id, 'approve', 'Test.', f.port), { code: 'forbidden' });
  }
  assert.throws(() => f.service.judge(f.caller, f.id, 'approve', 'Test.', f.port), { code: 'layer' });
  const result = await runBotTool('judge_approval', f.caller, { request_id: f.id, verdict: 'approve', reason: 'Test.' }, {});
  assert.equal(result.isError, true);
  assert.deepEqual(f.answered, []);
});

test('ordinary chat permission and approval-marked question events create no Bot review', () => {
  getDb().prepare("INSERT INTO nodes(id,workspace_id,kind,created_at) VALUES('ordinary','ws','chat',1)").run();
  bindBotApproval({ nodeId: 'ordinary', ownerUserId: 'alice', turnId: 'ordinary-turn' }, {
    event: 'permission_request', data: { requestId: 1, title: 'Approve?', options },
  });
  bindBotApproval({ nodeId: 'ordinary', ownerUserId: 'alice', turnId: 'ordinary-turn' }, {
    event: 'user_input_request', data: { requestId: 2, questions: [
      { question: 'Run?', multiSelect: false, options: [{ label: 'Yes' }, { label: 'No' }], approval: { approve: 'Yes', decline: 'No' } },
    ] },
  });
  assert.equal(count(), 0);
});

test('native runtime port refuses an ended/replaced turn even with a matching numeric request', async t => {
  const f = await setup('trust');
  f.capture();
  t.mock.method(chatHub, 'getPendingPermission', () => ({ requestId: 17, turnId: 'worker-1', options }));
  t.mock.method(chatHub, 'activeTurnIdForNode', () => 'worker-2');
  assert.equal(botApprovalAnswers.pending(f.service.get('alice', f.id)!), false);
});

test('native requests have distinct durable identities even when a provider repeats a numeric id', async t => {
  const f = await setup('trust');
  const log = { nodeId: f.task.sessionNodeId, chatId: f.task.sessionNodeId,
    turnId: 'worker-1', assistantId: 'assistant', nextSeq: 1 } as TurnLog;
  const event = { event: 'permission_request' as const, data: { requestId: 17, title: 'Approve?', options } };
  const first = stamp(log, event).ev, next = stamp(log, event).ev;
  assert.equal(first.event, 'permission_request');
  assert.equal(next.event, 'permission_request');
  if (first.event !== 'permission_request' || next.event !== 'permission_request') throw new Error('Wrong event');
  assert.notEqual(first.data.interactionId, next.data.interactionId);
  f.capture();
  t.mock.method(chatHub, 'getPendingPermission', () => ({ ...next.data, turnId: 'worker-1' }));
  t.mock.method(chatHub, 'activeTurnIdForNode', () => 'worker-1');
  assert.equal(botApprovalAnswers.pending({ ...f.service.get('alice', f.id)!, id: first.data.interactionId! }), false);
  const result = answerSessionPermission(f.session, { requestId: 17, optionId: 'once', interactionId: first.data.interactionId },
    { ...f.hub, getPendingPermission: () => ({ ...next.data, turnId: 'worker-1' }) });
  assert.equal(result.ok, false);
  assert.deepEqual(f.answered, []);
});
