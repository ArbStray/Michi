import { test } from 'node:test';
import assert from 'node:assert/strict';
import { botFixtures, openTask } from './helpers/botFixtures';
import { botTasks, onStopRequested } from '../src/services/bots/tasks';
import { botSteps } from '../src/services/bots/steps';
import { botLedger } from '../src/services/bots/ledger';
import { botEvents } from '../src/services/bots/events';
import { closeDb, getDb, initDb, runInTransaction } from '../src/services/db';
import { installBotTaskStop } from '../src/services/bots/taskLifecycle';
import { botRegistry } from '../src/services/bots/registry';
import { getNode } from '../src/services/dbRepository';
import { getDatabase } from '../src/services/pages/repository';
import { applyUserDatabaseEdits } from '../src/services/pages/databaseWrites';
import { openTaskDatabase } from '../src/services/pages/taskDatabase';
import { revertChange } from '../src/services/pages/pageChanges';
import { createPage } from '../src/services/pages/repository';
import { applyUserPageEdits } from '../src/services/pages/pageWrites';
import type { BotTaskRef } from 'michi-shared';

botFixtures();
const edit = (ref: BotTaskRef, ops: unknown[]) => applyUserDatabaseEdits({
  databaseId: ref.databaseId, ownerUserId: 'alice', revision: getDatabase(ref.databaseId, 'alice').revision, ops,
});
const finish = (ref: BotTaskRef, key = 'one') => {
  botSteps.start('alice', ref, { text: 'Verify', sourceKey: `start-${key}` });
  botSteps.finish('alice', ref, { result: 'Tests pass', sourceKey: `finish-${key}` });
};

test('one operation makes one root session and Pages row, preserving schema/views and notifying Pages', async () => {
  const db = openTaskDatabase({ ownerUserId: 'alice', workspaceId: 'ws' }).database;
  applyUserDatabaseEdits({ ownerUserId: 'alice', databaseId: db.id, revision: db.revision,
    ops: [{ op: 'column.add', column: { name: 'Custom', type: 'text' } }] });
  const before = getDatabase(db.id, 'alice');
  const page = createPage({ ownerUserId: 'alice', workspaceId: 'ws', title: 'Board' });
  applyUserPageEdits({ ownerUserId: 'alice', pageId: page.id, revision: page.revision,
    ops: [{ op: 'insert', after: null, block: { type: 'task-view' } }] });
  const version = () => (getDb().prepare('SELECT view_version AS v FROM pages WHERE id=?').get(page.id) as { v: number }).v;
  const oldVersion = version();
  const [task, again] = await Promise.all([openTask(), openTask()]);
  assert.deepEqual(task, again);
  closeDb(); initDb();
  assert.deepEqual(await openTask(), task);
  const after = getDatabase(db.id, 'alice');
  assert.deepEqual(after.views, before.views); assert.deepEqual(after.columns.slice(0, -1), before.columns);
  assert.deepEqual(after.columns.at(-1), { id: 'bot', name: 'Bot', type: 'select', options: [{ value: 'builder', label: 'builder' }] });
  assert.deepEqual(after.rows[0]!.values, { task: 'Fix phone', status: 'doing', bot: 'builder', threads: [task.sessionNodeId], next: '' });
  assert.ok(version() > oldVersion);
  const node = getDb().prepare(`SELECT tree_id,parent_node_id,bot_id,runtime_id,provider_id,model_id,reasoning,permission_mode,permission_approve_for_me FROM nodes WHERE id=?`)
    .get(task.sessionNodeId) as Record<string, unknown>;
  assert.equal(node.bot_id, 'builder'); assert.equal(node.parent_node_id, null); assert.ok(node.tree_id);
  assert.equal(node.runtime_id, 'codex'); assert.equal(node.provider_id, 'openai'); assert.equal(node.model_id, 'gpt');
  assert.equal(node.reasoning, 'high'); assert.equal(node.permission_mode, 'ask'); assert.equal(node.permission_approve_for_me, 1);
  assert.equal((getDb().prepare("SELECT COUNT(*) AS n FROM nodes WHERE bot_id='builder'").get() as { n: number }).n, 2);
  assert.equal(botLedger.page('alice', 'builder', 'builder', {}).lines.length, 1);
  assert.equal(botTasks.getBySessionNode('alice', task.sessionNodeId)?.ref.rowId, task.ref.rowId);
});
test('task opening rolls back graph, row, ledger and notifications together', async () => {
  let events = 0;
  const off = botEvents.subscribe('alice', () => { events++; });
  const unhook = botLedger.onLine(() => { throw new Error('ledger refused'); });
  try { await assert.rejects(openTask(), /ledger refused/); } finally { unhook(); off(); }
  assert.equal(events, 0);
  assert.equal((getDb().prepare('SELECT COUNT(*) AS n FROM bot_tasks').get() as { n: number }).n, 0);
  assert.equal((getDb().prepare("SELECT COUNT(*) AS n FROM nodes WHERE bot_id='builder'").get() as { n: number }).n, 1);
  assert.equal((await openTask()).state, 'running');
});
test('ordinary save, row delete and undo preserve task metadata and Steps', async () => {
  const task = await openTask(), { ref } = task;
  finish(ref);
  assert.throws(() => edit(ref, [{ op: 'row.update', id: ref.rowId, values: { task: 'Renamed', status: 'custom' } }]), /Its Bot sets Status/);
  edit(ref, [{ op: 'row.update', id: ref.rowId, values: { task: 'Renamed', status: 'doing' } }]);
  assert.equal(botTasks.get('alice', ref)!.title, 'Renamed');
  assert.equal(botTasks.get('alice', ref)!.status, 'doing');
  assert.equal(botTasks.get('alice', ref)!.steps.length, 1);
  const deleted = edit(ref, [{ op: 'row.delete', id: ref.rowId }]).applied[0]!;
  assert.equal(botTasks.get('alice', ref), null);
  assert.equal(botTasks.listForBot('alice', 'builder').tasks.length, 0);
  assert.equal((getDb().prepare('SELECT COUNT(*) AS n FROM task_steps').get() as { n: number }).n, 1);
  revertChange(deleted.id, 'alice', undefined, { allowUser: true });
  assert.equal(botTasks.get('alice', ref)!.steps[0]!.result, 'Tests pass');
  const { revision } = getDb().prepare("SELECT revision FROM bots WHERE id='builder'").get() as { revision: number };
  botRegistry.update('alice', 'builder', { expectRevision: revision, name: 'New name' });
  assert.equal(getDatabase(ref.databaseId, 'alice').columns.find(c => c.id === 'bot')!.options![0]!.label, 'New name');
  assert.equal(botTasks.get('alice', ref)!.status, 'doing', 'rename does not project status');
});
test('state transitions project Status and only new transitions append ledger entries', async () => {
  const { ref } = await openTask();
  const request = { id: 'rq1', kind: 'choice' as const, short: 'Choose A or B', since: 1 };
  assert.equal(botTasks.transition('alice', ref, { state: 'asking_bot', request, by: 'system' }).status, 'doing');
  const waiting = botTasks.transition('alice', ref, { state: 'waiting_user', request, by: 'system' });
  assert.equal(waiting.status, 'waiting');
  assert.equal(botTasks.transition('alice', ref, { state: 'waiting_user', request, by: 'system' }).rev, waiting.rev);
  assert.equal(botTasks.transition('alice', ref, { state: 'waiting_user',
    request: { since: 1, short: 'Choose A or B', kind: 'choice', id: 'rq1' }, by: 'system' }).rev, waiting.rev);
  // owner 2026-12-18: a Bot row's Status is read-only in Pages; only task transitions change it.
  assert.throws(() => edit(ref, [{ op: 'row.update', id: ref.rowId, values: { status: 'todo' } }]), /Its Bot sets Status/);
  assert.equal(botTasks.get('alice', ref)!.status, 'waiting');
  assert.equal(botTasks.transition('alice', ref, { state: 'running', by: 'system' }).status, 'doing');
  assert.equal(botTasks.transition('alice', ref, { state: 'failed', error: 'Tests failed', by: 'system' }).status, 'waiting');
  assert.throws(() => botTasks.transition('alice', ref, { state: 'asking_bot', request, by: 'system' }), /Cannot move/);
  botTasks.transition('alice', ref, { state: 'running', by: 'user' });
  assert.equal(botTasks.stop('alice', ref).status, 'todo');
  botTasks.transition('alice', ref, { state: 'running', by: 'user' });
  finish(ref);
  assert.equal(botTasks.markDone('alice', ref, { result: 'Fixed', by: 'bot' }).status, 'done');
  assert.deepEqual(botLedger.page('alice', 'builder', 'builder', {}).lines.map(l => l.kind),
    ['done', 'stopped', 'failed', 'needs_you', 'needs_bot', 'opened']);
});
test('bot completion needs evidence from this episode, no pending card, and never fabricates step results', async () => {
  const { ref } = await openTask();
  assert.throws(() => botTasks.markDone('alice', ref, { result: 'Fixed', by: 'bot' }), /No finished step/);
  finish(ref);
  botSteps.start('alice', ref, { text: 'More', sourceKey: 'more' });
  botSteps.waitOn('alice', ref, 'rq');
  assert.throws(() => botTasks.markDone('alice', ref, { result: 'Fixed', by: 'bot' }), /pending request/);
  botSteps.answer('alice', ref, 'rq', 'Choose A', 'user');
  botSteps.start('alice', ref, { text: 'Last', sourceKey: 'last' });
  const done = botTasks.markDone('alice', ref, { result: 'Fixed', by: 'bot' });
  assert.equal(done.steps[0]!.result, null); assert.equal(done.steps[0]!.closedBy, 'system');
  assert.equal(botTasks.markDone('alice', ref, { result: 'Fixed', by: 'bot' }).rev, done.rev);
  botTasks.transition('alice', ref, { state: 'running', by: 'user' });
  assert.throws(() => botTasks.markDone('alice', ref, { result: 'Fixed again', by: 'bot' }), /this work episode/);
  finish(ref, 'two');
  botTasks.markDone('alice', ref, { result: 'Fixed again', by: 'bot' });
  assert.equal(botLedger.page('alice', 'builder', 'builder', {}).lines.filter(l => l.kind === 'done').length, 2);
});
test('user Done checks revision, requests stop first, then withdraws the exact card without a conclusion', async () => {
  const { ref } = await openTask();
  botSteps.start('alice', ref, { text: 'Choose', sourceKey: 's' });
  botSteps.waitOn('alice', ref, 'rq');
  const waiting = botTasks.transition('alice', ref, { state: 'waiting_user', request: { id: 'rq', kind: 'choice', short: 'Choose', since: 1 }, by: 'system' });
  let stops = 0;
  const off = onStopRequested((owner, task) => {
    stops++; assert.equal(owner, 'alice'); assert.equal(task.request!.id, 'rq');
    assert.equal(botTasks.get('alice', ref)!.state, 'waiting_user');
  });
  try {
    assert.throws(() => botTasks.markDone('alice', ref, { result: null, by: 'user', expectRev: waiting.rev - 1 }), /revision/);
    assert.equal(stops, 0);
    const done = botTasks.markDone('alice', ref, { result: null, by: 'user', expectRev: waiting.rev });
    assert.equal(stops, 1); assert.equal(done.request, null); assert.equal(done.state, 'done');
    assert.equal(done.steps[0]!.closedBy, 'user'); assert.equal(done.steps[0]!.result, null);
    assert.equal(botLedger.page('alice', 'builder', 'builder', {}).lines[0]!.kind, 'marked_done');
  } finally { off(); }
});
test('handoff is attributable and outgoing only includes open or recent ended work', async () => {
  const task = await botTasks.openTask('alice', { botId: 'reviewer', title: 'Review', goal: 'Review diff', origin: 'handoff',
    requesterBotId: 'builder', replyTo: { botId: 'builder', nodeId: 'builder-main', task: null }, operationId: 'handoff' });
  assert.equal(task.ref.workspaceId, 'other');
  assert.equal(botTasks.listForBot('alice', 'builder').outgoing[0]!.ref.rowId, task.ref.rowId);
  assert.deepEqual(botLedger.page('alice', 'reviewer', 'reviewer', {}).lines.map(l => l.kind), ['handed_in', 'opened']);
  assert.equal(botLedger.page('alice', 'builder', 'builder', {}).lines[0]!.kind, 'handed_out');
  botTasks.stop('alice', task.ref);
  getDb().prepare('UPDATE bot_tasks SET ended_at=1 WHERE row_id=?').run(task.ref.rowId);
  assert.equal(botTasks.listForBot('alice', 'builder').outgoing.length, 0);
});
test('owners, workspace lifecycle, and operation identities cannot cross boundaries', async () => {
  const task = await openTask();
  assert.equal(botTasks.get('bob', task.ref), null);
  assert.throws(() => botTasks.stop('bob', task.ref), /Task not found/);
  await assert.rejects(openTask('op', 'reviewer'), /operationId/);
  await assert.rejects(openTask('foreign', 'foreign-bot'), /Bot not found/);
  getDb().prepare("UPDATE workspaces SET archived_at=1 WHERE id='ws'").run();
  assert.equal(botTasks.get('alice', task.ref), null);
  await assert.rejects(openTask('archived'), /Live workspace/);
});

test('user tasks start idle and stopped waiting work can start a fresh episode', async () => {
  const task = await botTasks.openTask('alice', { botId: 'builder', title: 'New task', goal: '', origin: 'user', operationId: 'user' });
  assert.equal(task.state, 'idle'); assert.equal(task.status, 'todo');
  assert.equal(botTasks.openTasks('alice', 'builder', 20).length, 0);
  botTasks.transition('alice', task.ref, { state: 'running', by: 'user' });
  botSteps.start('alice', task.ref, { text: 'Ask', sourceKey: 's' });
  botSteps.waitOn('alice', task.ref, 'old-request');
  let stops = 0;
  const off = onStopRequested(() => { stops++; });
  try {
    assert.equal(botTasks.stop('alice', task.ref).steps[0]!.status, 'waiting');
    botTasks.stop('alice', task.ref);
    assert.equal(stops, 1);
    assert.equal(botSteps.answer('alice', task.ref, 'old-request', 'Late answer', 'user'), null);
  } finally { off(); }
  botTasks.transition('alice', task.ref, { state: 'running', by: 'user' });
  assert.equal(botSteps.answer('alice', task.ref, 'old-request', 'Old answer', 'user'), null);
  finish(task.ref, 'new');
  assert.equal(botTasks.markDone('alice', task.ref, { result: 'Finished', by: 'bot' }).state, 'done');
});

test('task results enforce the code-point cap and open task headers are bounded', async () => {
  const first = await openTask('first');
  await openTask('second');
  assert.equal(botTasks.openTasks('alice', 'builder', 1).length, 1);
  finish(first.ref);
  assert.throws(() => botTasks.markDone('alice', first.ref, { result: '😀'.repeat(601), by: 'bot' }), /600/);
  assert.equal(botTasks.get('alice', first.ref)!.state, 'running');
  assert.equal(botTasks.markDone('alice', first.ref, { result: '😀'.repeat(600), by: 'bot' }).result, '😀'.repeat(600));
});
test('a person\'s Stop and Mark Done cancel the task session turn after commit, not on rollback', async () => {
  const first = await openTask();
  const cancelled: Array<{ id: string; state: string }> = [];
  const off = installBotTaskStop({ cancel: id => { cancelled.push({ id, state: botTasks.getBySessionNode('alice', id)!.state }); return true; } });
  try {
    assert.throws(() => runInTransaction(() => { botTasks.stop('alice', first.ref); throw new Error('abort'); }), /abort/);
    assert.deepEqual(cancelled, []);
    botTasks.stop('alice', first.ref);
    assert.deepEqual(cancelled, [{ id: first.sessionNodeId, state: 'stopped' }]);
    const second = await openTask('op-second');
    botTasks.markDone('alice', second.ref, { result: null, by: 'user' });
    assert.deepEqual(cancelled.at(-1), { id: second.sessionNodeId, state: 'done' });
  } finally { off(); }
});
test('open work finishes on the settings it started with; the session follows the Bot once the episode ends', async () => {
  const task = await openTask();
  const before = getDb().prepare('SELECT permission_mode, permission_approve_for_me FROM nodes WHERE id=?').get(task.sessionNodeId);
  const revision = (getDb().prepare("SELECT revision FROM bots WHERE id='builder'").get() as { revision: number }).revision;
  botRegistry.update('alice', 'builder', { expectRevision: revision, permissionTier: 'yolo' });
  assert.equal(getNode('builder-main')?.permission_mode, 'yolo');
  assert.deepEqual(getDb().prepare('SELECT permission_mode, permission_approve_for_me FROM nodes WHERE id=?').get(task.sessionNodeId), before);
  finish(task.ref);
  botTasks.markDone('alice', task.ref, { result: 'Fixed', by: 'bot' });
  assert.equal(getNode(task.sessionNodeId)?.permission_mode, 'yolo');
  assert.equal(getNode(task.sessionNodeId)?.permission_approve_for_me, 0);
});
test('a person can mark a stopped task Done (owner 2026-12-18)', async () => {
  const task = await openTask('stopped-done');
  botTasks.stop('alice', task.ref);
  const done = botTasks.markDone('alice', task.ref, { result: null, by: 'user' });
  assert.equal(done.state, 'done');
  assert.equal(done.status, 'done');
});

test('a dispatched task records the reply that opened it, only from a live conversation of the dispatching Bot', async () => {
  const turn = (turnId: string, nodeId: string) => getDb().prepare(`INSERT INTO turns (turn_id,node_id,assistant_message_id,status,started_at,updated_at)
    VALUES (?,?,?,'active',1,1)`).run(turnId, nodeId, `a-${turnId}`);
  turn('t-main', 'builder-main'); turn('t-reviewer', 'reviewer-main'); turn('t-foreign', 'foreign-bot-main');
  const open = (operationId: string, dispatchedFrom?: { nodeId: string; turnId: string } | null, extra: object = {}) =>
    botTasks.openTask('alice', { botId: 'builder', title: 'Fix phone', goal: 'Fix and verify', origin: 'bot', operationId, dispatchedFrom, ...extra });
  const task = await open('from-main', { nodeId: 'builder-main', turnId: 't-main' });
  assert.deepEqual(task.parentMessage, { nodeId: 'builder-main', messageId: 'a-t-main' });
  // It survives a restart and reads the same through every owner-scoped read; another owner reads nothing.
  closeDb(); initDb();
  assert.deepEqual(botTasks.get('alice', task.ref)?.parentMessage, { nodeId: 'builder-main', messageId: 'a-t-main' });
  assert.deepEqual(botTasks.listForBot('alice', 'builder').tasks[0]!.parentMessage, { nodeId: 'builder-main', messageId: 'a-t-main' });
  assert.equal(botTasks.get('bob', task.ref), null);
  // A retry of the same operation returns the task as first recorded.
  assert.deepEqual((await open('from-main', { nodeId: 'reviewer-main', turnId: 't-reviewer' })).parentMessage, task.parentMessage);
  // No reference is kept to a turn that is not this Bot's, not this owner's, unknown, or in another conversation.
  for (const [id, from] of [
    ['other-bot', { nodeId: 'reviewer-main', turnId: 't-reviewer' }],
    ['other-owner', { nodeId: 'foreign-bot-main', turnId: 't-foreign' }],
    ['unknown-turn', { nodeId: 'builder-main', turnId: 'missing' }],
    ['wrong-node', { nodeId: task.sessionNodeId, turnId: 't-main' }],
    ['none', null], ['absent', undefined],
  ] as const) assert.equal((await open(id, from)).parentMessage, null, id);
  // A handoff's reply is the requester's: recorded from the requester's conversation, not the receiving Bot's.
  const handed = await botTasks.openTask('alice', { botId: 'reviewer', title: 'Review', goal: 'Review it', origin: 'handoff', operationId: 'handoff',
    requesterBotId: 'builder', replyTo: { botId: 'builder', nodeId: 'builder-main', task: null }, dispatchedFrom: { nodeId: 'builder-main', turnId: 't-main' } });
  assert.deepEqual(handed.parentMessage, { nodeId: 'builder-main', messageId: 'a-t-main' });
  assert.equal((await botTasks.openTask('alice', { botId: 'reviewer', title: 'Review', goal: 'Review it', origin: 'handoff', operationId: 'handoff-2',
    requesterBotId: 'builder', replyTo: { botId: 'builder', nodeId: 'builder-main', task: null }, dispatchedFrom: { nodeId: 'reviewer-main', turnId: 't-reviewer' } })).parentMessage, null);
  // Nor is a conversation in a workspace that is not this owner's, even the Bot's own.
  getDb().prepare("UPDATE nodes SET workspace_id='foreign' WHERE id='builder-main'").run();
  assert.equal((await open('foreign-workspace', { nodeId: 'builder-main', turnId: 't-main' })).parentMessage, null);
  getDb().prepare("UPDATE nodes SET workspace_id='ws' WHERE id='builder-main'").run();
  // A deleted dispatching conversation is not referenced.
  getDb().prepare("UPDATE nodes SET deleted_at=2 WHERE id='builder-main'").run();
  assert.equal((await open('deleted-node', { nodeId: 'builder-main', turnId: 't-main' })).parentMessage, null);
  // A task opened before the column reads as null.
  getDb().prepare('UPDATE bot_tasks SET parent_message=NULL WHERE row_id=?').run(task.ref.rowId);
  assert.equal(botTasks.get('alice', task.ref)?.parentMessage, null);
});
