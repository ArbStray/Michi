import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime/internal/core/descriptors';
import { nodePermissionForTier, type BotCreateInput } from 'michi-shared';
import type { AgentRuntime } from '../src/agents/types';
import { registerRuntime, unregisterRuntime } from '../src/agents/registry';
import { closeDb, getDb, getDbPath, initDb, runInTransaction } from '../src/services/db';
import { getNode, saveNode, saveWorkspace } from '../src/services/dbRepository';
import { botNodes, botRegistry } from '../src/services/bots/registry';
import { botEvents, encodeBotsChangedEvent } from '../src/services/bots/events';
import { ensureDurableGraphNode } from '../src/services/graphCommands';
import { dbWorker, initDbWorker, shutdownDbWorker } from '../src/services/dbWorkerClient';
import { insertChildThreadNode } from '../src/services/childThreadSession';
import { queueChatModelChange } from '../src/services/chatModelChange';
import { writeNodePermissionMode } from '../src/services/chatPermissions';
import { updateAgentConfig } from '../src/services/agentConfig';
import { applyPendingChatModel, hasPendingChatModel } from '../src/services/chatModelChange';
import type { AgentSession } from '../src/agents/types';
import { ChatManager } from '../src/services/chatManager';

let dir: string;
const originalCloud = process.env.MICHI_CLOUD;
const originalDir = process.env.MICHI_DATA_DIR;
export const botInput = (): BotCreateInput => ({
  name: 'Builder', role: 'Build things', shape: 'hex', color: 'c1', defaultWorkspaceId: 'ws',
  runtime: { runtimeId: 'bots-test', modelId: 'small', reasoning: 'low' },
  permissionTier: 'approve_for_me', memoryMode: 'own', readExclusions: [],
});
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-bots-'));
  process.env.MICHI_DATA_DIR = dir;
  process.env.MICHI_CLOUD = '1';
  closeDb(); initDb();
  saveWorkspace({ id: 'ws', name: 'Workspace', owner_user_id: 'alice', created_at: 1, updated_at: 1 });
  saveWorkspace({ id: 'foreign', name: 'Foreign', owner_user_id: 'bob', created_at: 1, updated_at: 1 });
  registerRuntime({
    id: 'bots-test', label: 'Bots test', descriptor: UNKNOWN_RUNTIME_DESCRIPTOR,
    capabilities: { models: true, providerModels: false, reasoning: true, supportedReasoningLevels: ['low', 'high'] },
    listModels: async () => ['small', 'large'].map(id => ({ id, label: id, supportedReasoningLevels: ['low', 'high'] })),
  } as unknown as AgentRuntime);
  updateAgentConfig({ runtime: 'bots-test', modelByRuntime: { 'bots-test': 'small' } }, 'alice');
});
afterEach(async () => {
  await shutdownDbWorker();
  unregisterRuntime('bots-test');
  closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
  if (originalCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = originalCloud;
  if (originalDir === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = originalDir;
});

test('creates one owned main chat, validates identity and CAS, and archives without deleting conversations', async () => {
  const events: string[] = [];
  const foreignEvents: string[] = [];
  const off = botEvents.subscribe('alice', e => events.push(e.botId));
  const offBob = botEvents.subscribe('bob', e => foreignEvents.push(e.botId));
  try {
    const bot = await botRegistry.create('alice', botInput());
    const node = getNode(bot.mainNodeId)!;
    assert.equal(node.bot_id, bot.id);
    assert.equal(node.parent_node_id, null);
    assert.equal(node.runtime_id, 'bots-test');
    assert.equal(node.model_id, 'small');
    assert.equal(node.reasoning, 'low');
    assert.equal(node.permission_mode, 'ask');
    assert.equal(node.permission_approve_for_me, 1);
    assert.deepEqual(events, [bot.id]);
    assert.deepEqual(foreignEvents, []);
    assert.equal(botRegistry.get('bob', bot.id), null);
    assert.equal(botRegistry.findByName('alice', ' ＢＵＩＬＤＥＲ ')?.id, bot.id);
    await assert.rejects(botRegistry.create('alice', { ...botInput(), name: ' builder ' }), { code: 'conflict' });
    assert.equal((getDb().prepare('SELECT COUNT(*) AS n FROM nodes WHERE bot_id=?').get(bot.id) as { n: number }).n, 1);
    assert.throws(() => botRegistry.update('alice', bot.id, { expectRevision: 9, role: 'stale' }), { code: 'conflict' });
    const updated = botRegistry.update('alice', bot.id, {
      expectRevision: 1, runtime: { ...botInput().runtime, modelId: 'large' }, permissionTier: 'trust',
    });
    assert.equal(updated.revision, 2);
    assert.equal(getNode(node.id)?.model_id, 'small');
    assert.equal(JSON.parse(getNode(node.id)!.pending_model_change!).modelId, 'large');
    assert.equal(getNode(node.id)?.permission_mode, 'trust');
    assert.throws(() => botRegistry.archive('bob', bot.id), { code: 'not_found' });
    botRegistry.archive('alice', bot.id);
    assert.deepEqual(botRegistry.list('alice'), []);
    assert.ok(getNode(node.id));
    assert.equal((await botRegistry.create('alice', botInput())).name, 'Builder');
  } finally { off(); offBob(); }
});

test('a new Bot starts with the memory text it was created with, empty when none was given', async () => {
  const bot = await botRegistry.create('alice', { ...botInput(), memory: 'Phone web only.\n不动桌面。' });
  assert.equal(bot.memory, 'Phone web only.\n不动桌面。');
  assert.equal(botRegistry.get('alice', bot.id)?.memory, 'Phone web only.\n不动桌面。');
  assert.equal((await botRegistry.create('alice', { ...botInput(), name: 'Reviewer' })).memory, '');
  // A later Save that leaves memory out keeps it.
  assert.equal(botRegistry.update('alice', bot.id, { expectRevision: 1, role: 'Builds' }).memory, 'Phone web only.\n不动桌面。');
});

test('validates workspace, exclusions, lengths, and runtime profile without partial writes', async () => {
  for (const patch of [
    { name: ' ' }, { name: '😀'.repeat(41) }, { role: 'x'.repeat(2001) }, { memory: 'x'.repeat(8001) }, { memory: 7 },
    { defaultWorkspaceId: 'foreign' }, { defaultWorkspaceId: 'absent' },
    { readExclusions: ['missing'] }, { runtime: { runtimeId: 'bots-test', modelId: '' } },
    { runtime: { runtimeId: 'bots-test', modelId: 'small', reasoning: 'invalid' } },
  ]) await assert.rejects(botRegistry.create('alice', { ...botInput(), ...patch } as BotCreateInput));
  assert.equal(botRegistry.list('alice').length, 0);
  const foreign = await botRegistry.create('bob', { ...botInput(), defaultWorkspaceId: 'foreign' });
  await assert.rejects(botRegistry.create('alice', { ...botInput(), readExclusions: [foreign.id] }));
  getDb().prepare('UPDATE workspaces SET archived_at=2 WHERE id=?').run('ws');
  await assert.rejects(botRegistry.create('alice', botInput()));
});

test('builtin initialization is idempotent under concurrent first reads and its identity is fixed', async () => {
  const [a, b] = await Promise.all([botRegistry.ensureBuiltin('alice', 'ws'), botRegistry.ensureBuiltin('alice', 'ws')]);
  assert.equal(a.id, b.id);
  assert.equal(a.mainNodeId, b.mainNodeId);
  assert.equal(a.name, 'Michi');
  assert.equal(a.shape, 'michi');
  assert.equal(a.color, null);
  assert.equal(a.memoryMode, 'shared');
  assert.equal(a.permissionTier, 'trust');
  assert.equal(getNode(a.mainNodeId)?.permission_mode, nodePermissionForTier('trust').mode);
  assert.throws(() => botRegistry.archive('alice', a.id), { code: 'forbidden' });
  assert.throws(() => botRegistry.update('alice', a.id, { expectRevision: 1, name: 'Other' }), { code: 'forbidden' });
});

test('both graph writers and agent child threads inherit Bot ownership; snapshots cannot change it', async () => {
  const bot = await botRegistry.create('alice', botInput());
  const parent = getNode(bot.mainNodeId)!;
  const input = (id: string) => ({
    workspace: { id: 'ws', name: 'Workspace', createdAt: 1, activeTreeId: parent.tree_id },
    node: { id, treeId: parent.tree_id, parentNodeId: parent.id, kind: 'chat', createdAt: 2 },
    edges: [], ownerUserId: 'alice',
  });
  ensureDurableGraphNode(input('child'));
  await initDbWorker(getDbPath());
  await dbWorker.ensureDurableGraphNode(input('worker'));
  insertChildThreadNode({ parent, childNodeId: 'agent-child', title: 'Branch', createdAt: 3 });
  for (const id of ['child', 'worker', 'agent-child']) {
    assert.equal(getNode(id)?.bot_id, bot.id);
    assert.equal(getNode(id)?.model_id, 'small');
    const row = getNode(id)!;
    saveNode({ id, workspace_id: row.workspace_id, tree_id: row.tree_id, parent_node_id: row.parent_node_id, kind: row.kind,
      status: row.status, minimized: 0, spawned_by_agent: row.spawned_by_agent, created_at: row.created_at,
      bot_id: null, model_id: 'forged', reasoning: 'high' }, 'alice');
    assert.equal(getNode(id)?.bot_id, bot.id);
    assert.equal(getNode(id)?.model_id, 'small');
    assert.equal(botNodes.bindingForNode(id, 'alice')?.role, 'branch');
    assert.equal(botNodes.bindingForNode(id, 'bob'), null);
  }
  saveNode({ id: 'ordinary', workspace_id: 'ws', kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 4, bot_id: bot.id });
  assert.equal(getNode('ordinary')?.bot_id, null);
  assert.equal(botNodes.bindingForNode('ordinary', 'alice'), null);
  assert.equal(botNodes.bindingForNode(parent.id, 'alice')?.role, 'main');
});

test('chat settings writers refuse Bot model and permission edits, ordinary chats still work', async () => {
  const bot = await botRegistry.create('alice', botInput());
  assert.throws(() => writeNodePermissionMode(bot.mainNodeId, 'yolo', 'alice'), /Change it in Bot settings/);
  await assert.rejects(queueChatModelChange(getNode(bot.mainNodeId)!, { modelId: 'large' }, 'user', 'alice'), /Change it in Bot settings/);
  saveNode({ id: 'ordinary', workspace_id: 'ws', kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 4 });
  writeNodePermissionMode('ordinary', 'yolo', 'alice');
  assert.equal(getNode('ordinary')?.permission_mode, 'yolo');
  getDb().prepare("UPDATE nodes SET runtime_id='bots-test', model_id='small' WHERE id='ordinary'").run();
  assert.equal((await queueChatModelChange(getNode('ordinary')!, { modelId: 'large' }, 'user', 'alice')).modelId, 'large');
});

test('Bot feed encoding is one SSE frame', () => {
  assert.equal(encodeBotsChangedEvent({ change: 'bot', botId: 'b', workspaceId: 'w', at: 42 }),
    'event: bots_changed\ndata: {"change":"bot","botId":"b","workspaceId":"w","at":42}\n\n');
});

test('a rolled-back settings transaction publishes no invalidation and leaves the profile unchanged', async () => {
  const bot = await botRegistry.create('alice', botInput());
  const events: string[] = [];
  const off = botEvents.subscribe('alice', event => events.push(event.botId));
  try {
    assert.throws(() => runInTransaction(() => {
      botRegistry.update('alice', bot.id, { expectRevision: 1, name: 'Rolled back', runtime: { ...bot.runtime, modelId: 'large' } });
      throw new Error('abort');
    }), /abort/);
    assert.equal(botRegistry.get('alice', bot.id)?.name, 'Builder');
    assert.equal(botRegistry.get('alice', bot.id)?.revision, 1);
    assert.equal(getNode(bot.mainNodeId)?.pending_model_change, null);
    assert.deepEqual(events, []);
  } finally { off(); }
});

test('task and nested branch bindings and list facts stay with their owner', async () => {
  const bot = await botRegistry.create('alice', botInput());
  const other = await botRegistry.create('alice', { ...botInput(), name: 'Reviewer' });
  getDb().prepare(`INSERT INTO page_databases
    (id, owner_user_id, workspace_id, title, columns_json, views_json, updated_at, created_at)
    VALUES ('db','alice','ws','Tasks','[]','[]',1,1)`).run();
  const task = (id: string, botId: string, state: string) => {
    saveNode({ id, workspace_id: 'ws', kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
    getDb().prepare('UPDATE nodes SET bot_id=? WHERE id=?').run(botId, id);
    getDb().prepare(`INSERT INTO page_database_rows (database_id,id,position,values_json,rev,updated_at)
      VALUES ('db',?,0,'{}',1,1)`).run(id);
    getDb().prepare(`INSERT INTO bot_tasks
      (database_id,row_id,owner_user_id,workspace_id,bot_id,session_node_id,title,state,origin,started_at,updated_at)
      VALUES ('db',?,'alice','ws',?,?,?,?,'user',1,1)`).run(id, botId, id, id, state);
  };
  task('waiting', bot.id, 'waiting_user');
  task('failed', bot.id, 'failed');
  task('running', bot.id, 'asking_bot');
  task('foreign-bot', other.id, 'waiting_user');
  insertChildThreadNode({ parent: getNode('running')!, childNodeId: 'nested', title: 'Nested', createdAt: 2 });
  assert.equal(botNodes.bindingForNode('running', 'alice')?.role, 'task');
  assert.deepEqual(botNodes.bindingForNode('nested', 'alice')?.task, { workspaceId: 'ws', databaseId: 'db', rowId: 'running' });
  assert.equal(botNodes.bindingForNode('nested', 'bob'), null);
  const message = (id: string, role: string, content: string, seq: number) =>
    getDb().prepare('INSERT INTO messages (id,node_id,role,content,seq,created_at) VALUES (?,?,?,?,?,?)')
      .run(id, bot.mainNodeId, role, content, seq, seq);
  const listed = () => botRegistry.list('alice').find(b => b.id === bot.id)!;
  // Before any message the row has no line, and its time is the Bot's creation or its tasks' last change.
  getDb().prepare("UPDATE bot_tasks SET state='done' WHERE bot_id=?").run(bot.id);
  assert.equal(listed().preview, null);
  assert.equal(listed().lastActivityAt, bot.createdAt);
  getDb().prepare("UPDATE bot_tasks SET updated_at=? WHERE row_id='running'").run(bot.createdAt + 50);
  assert.equal(listed().lastActivityAt, bot.createdAt + 50);
  // The user's own line carries no "You:" prefix, whatever its language: the interface adds it.
  message('u', 'user', '开始', bot.createdAt + 100);
  assert.deepEqual(listed().preview, { kind: 'reply', text: '开始', at: bot.createdAt + 100, by: 'user' });
  message('u2', 'user', 'Start', bot.createdAt + 200);
  assert.deepEqual(listed().preview, { kind: 'reply', text: 'Start', at: bot.createdAt + 200, by: 'user' });
  message('a', 'assistant', 'Done', bot.createdAt + 300);
  message('u3', 'user', 'Next', bot.createdAt + 400);
  getDb().prepare('UPDATE nodes SET completion_seq=2, seen_completion_seq=1 WHERE id=?').run(bot.mainNodeId);
  let item = listed();
  assert.deepEqual(item.preview, { kind: 'reply', text: 'Done', at: bot.createdAt + 300, by: 'bot' });
  assert.equal(item.lastActivityAt, bot.createdAt + 400, 'the newest message, the user\'s included');
  assert.equal(item.unread, true);
  // A failure shows in place of the reply; a pending request shows before a failure.
  getDb().prepare("UPDATE bot_tasks SET state='failed', error='npm test exited 1', ended_at=?, updated_at=? WHERE row_id='failed'")
    .run(bot.createdAt + 500, bot.createdAt + 500);
  getDb().prepare(`UPDATE page_database_rows SET values_json='{"task":"Fix phone keyboard"}' WHERE id='failed'`).run();
  item = listed();
  assert.deepEqual(item.preview, { kind: 'failed', text: 'Fix phone keyboard · npm test exited 1', at: bot.createdAt + 500, by: 'bot' });
  assert.equal(item.lastActivityAt, bot.createdAt + 500);
  getDb().prepare("UPDATE bot_tasks SET state='waiting_user', request=? WHERE row_id='waiting'")
    .run(JSON.stringify({ id: 'rq', kind: 'approval', short: 'npm test needs your OK', since: bot.createdAt + 450 }));
  getDb().prepare("UPDATE bot_tasks SET state='running' WHERE row_id='running'").run();
  item = listed();
  assert.deepEqual(item.preview, { kind: 'pending', text: 'npm test needs your OK · waiting', at: bot.createdAt + 450, by: 'bot' });
  assert.equal(item.pendingCount, 2);
  assert.equal(item.running, true);
  // Each Bot's line is about its own tasks; a request with no short line still names the task.
  assert.deepEqual(botRegistry.list('alice').find(b => b.id === other.id)?.preview, { kind: 'pending', text: 'foreign-bot', at: 1, by: 'bot' });
  getDb().prepare("UPDATE bot_tasks SET state='done' WHERE bot_id=?").run(bot.id);
  assert.equal(listed().preview?.kind, 'reply');
  getDb().prepare(`INSERT INTO turns (turn_id,node_id,assistant_message_id,status,started_at,updated_at)
    VALUES ('active',?,'a-active','active',1,1)`).run(bot.mainNodeId);
  assert.equal(botRegistry.list('alice').find(b => b.id === bot.id)?.running, true);
  assert.deepEqual(botRegistry.list('bob'), []);
  getDb().prepare("UPDATE bot_tasks SET state='waiting_user' WHERE row_id='waiting'").run();
  const prior = getNode('waiting')!;
  botRegistry.update('alice', bot.id, { expectRevision: 1, permissionTier: 'yolo', runtime: { ...bot.runtime, modelId: 'large' } });
  assert.deepEqual(getNode('waiting'), prior, 'open work finishes on the settings it started with');
  assert.equal(getNode('running')?.permission_mode, 'yolo', 'a finished task follows from its next message');
  assert.equal(JSON.parse(getNode('running')!.pending_model_change!).modelId, 'large');
});

test('a Bot pending profile crosses runtime/provider only at the next turn, and restores on failure', async () => {
  const bot = await botRegistry.create('alice', botInput());
  registerRuntime({ id: 'bots-next' } as AgentRuntime);
  try {
    botRegistry.update('alice', bot.id, { expectRevision: 1,
      runtime: { runtimeId: 'bots-next', providerId: 'provider', modelId: 'other', reasoning: 'high' } });
    assert.equal(getNode(bot.mainNodeId)?.runtime_id, 'bots-test');
    assert.equal(hasPendingChatModel(bot.mainNodeId), true);
    const session = { id: bot.mainNodeId, runtimeId: 'bots-test' } as AgentSession;
    const replacement = { id: bot.mainNodeId, runtimeId: 'bots-next' } as AgentSession;
    let selection: unknown;
    const result = await applyPendingChatModel(bot.mainNodeId, session, 'alice', async (_id, profile) => {
      selection = profile; return replacement;
    });
    assert.equal(result.session, replacement);
    assert.deepEqual(selection, { runtimeId: 'bots-next', providerId: 'provider', modelId: 'other', reasoning: 'high', source: 'user' });
    assert.equal(hasPendingChatModel(bot.mainNodeId), false);
    botRegistry.update('alice', bot.id, { expectRevision: 2,
      runtime: { runtimeId: 'bots-next', providerId: 'provider', modelId: 'other', reasoning: 'high' } });
    let calls = 0;
    const recovered = await applyPendingChatModel(bot.mainNodeId, session, 'alice', async (_id, profile) => {
      if (++calls === 1) throw new Error('unavailable');
      assert.equal(profile.runtimeId, 'bots-test');
      return session;
    });
    assert.equal(recovered.session, session);
    assert.equal(recovered.warning?.code, 'model_change_failed');
    assert.equal(hasPendingChatModel(bot.mainNodeId), false);
    await assert.rejects(new ChatManager(undefined).resolvePrimaryAgentBinding({
      ownerUserId: 'alice', workspaceId: 'ws', nodeId: bot.mainNodeId, definitionId: 'anything',
    }), /Change it in Bot settings/);
  } finally { unregisterRuntime('bots-next'); }
});

test('opening a Bot session brings a drifted permission back to its tier without the chat writer', async () => {
  const bot = await botRegistry.create('alice', botInput());
  getDb().prepare("UPDATE nodes SET permission_mode='yolo', permission_approve_for_me=0 WHERE id=?").run(bot.mainNodeId);
  const binding = await new ChatManager(undefined).resolvePrimaryAgentBinding({ ownerUserId: 'alice', workspaceId: 'ws', nodeId: bot.mainNodeId });
  assert.equal(binding?.definitionRevision, bot.revision);
  assert.equal(getNode(bot.mainNodeId)?.permission_mode, 'ask');
  assert.equal(getNode(bot.mainNodeId)?.permission_approve_for_me, 1);
});

test('a settings update reaches every conversation of the Bot, not only its main chat', async () => {
  const bot = await botRegistry.create('alice', botInput());
  const parent = getNode(bot.mainNodeId)!;
  insertChildThreadNode({ parent, childNodeId: 'bot-branch', title: 'Branch', createdAt: 3 });
  saveNode({ id: 'ordinary', workspace_id: 'ws', kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 4 });
  botRegistry.update('alice', bot.id, { expectRevision: 1, runtime: { ...bot.runtime, modelId: 'large' }, permissionTier: 'yolo' });
  for (const id of [bot.mainNodeId, 'bot-branch']) {
    assert.equal(getNode(id)?.permission_mode, 'yolo', id);
    assert.equal(JSON.parse(getNode(id)!.pending_model_change!).modelId, 'large', id);
  }
  assert.equal(getNode('ordinary')?.pending_model_change ?? null, null);
  assert.notEqual(getNode('ordinary')?.permission_mode, 'yolo');
});
