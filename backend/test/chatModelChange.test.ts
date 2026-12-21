import './isolatedConfigDir';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatHub } from '../src/agents/chatHub';
import { registerRuntime, unregisterRuntime } from '../src/agents/registry';
import type { AgentRuntime, AgentSession, AgentTurnInput } from '../src/agents/types';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime/internal/core/descriptors';
import type { ChatStreamEvent } from 'michi-shared';
import { closeDb, getDb, initDb } from '../src/services/db';
import { getNode, saveNode, saveTree, saveWorkspace } from '../src/services/dbRepository';
import { applyChatModelChange, applyPendingChatModel, chatModelSelectionResponse, hasPendingChatModel, pendingChatModel, queueChatModelChange } from '../src/services/chatModelChange';
import { chatSettingsTool } from '../src/services/chatSettings';
import { ChatManager } from '../src/services/chatManager';
import { clearAllSessions, registerSession } from '../src/agents/sessionRegistry';
import { chatOwner } from '../src/agents/ownerMapping';
import { acquireSessionRestoreLock } from '../src/services/nativeResume';
import { activeTurnRow } from './helpers/checkinNodes';

const id = 'pending-model-node';
const runtimeId = 'pending-model-runtime';
let sent: Array<{ model: string | null | undefined; effort: string | null; input?: AgentTurnInput }>;
let switched: string[];
let events: ChatStreamEvent[];
let failSwitch: boolean;
let current: AgentSession;
let hub: ChatHub;

function session(model = 'small', effort: string | null = 'low'): AgentSession {
  const value: AgentSession = {
    id, nativeSessionId: 'native-pending-model', runtimeId, currentModelId: model,
    getHistory: () => [], getPendingAssistant: () => undefined, cancel: () => {},
    async setModel(next) {
      switched.push(next);
      if (failSwitch) throw new Error('provider refused model');
      value.currentModelId = next;
    },
    async *send(_text, input) {
      sent.push({ model: value.currentModelId, effort, input });
      yield { kind: 'chunk', text: 'Answer' };
      yield { kind: 'turn_end', stopReason: 'end_turn' };
    },
  };
  return value;
}

const manager = new ChatManager(undefined, '/tmp');
const restore = manager.restoreModelSelection.bind(manager);

before(() => {
  initDb();
  saveWorkspace({ id: 'pending-ws', name: 'Pending model', cwd: '/tmp', created_at: 1, updated_at: 1, settings: null });
  saveTree({ id: 'pending-tree', workspace_id: 'pending-ws', root_node_id: id, last_active_at: 1, created_at: 1 });
  registerRuntime({
    id: runtimeId, label: 'Pending model test', descriptor: UNKNOWN_RUNTIME_DESCRIPTOR,
    capabilities: { modes: false, permissions: false, models: true, providerModels: false,
      reasoning: true, supportedReasoningLevels: ['low', 'high'], nativeResumeSettings: ['model', 'reasoning'], apiKeys: false, warmSessions: false,
      saveContext: false, spawnBranches: false, nativeResume: true },
    listModels: async () => ['small', 'large', 'user-pick'].map(id => ({ id, label: id,
      supportedReasoningLevels: ['low', 'high'], defaultReasoning: 'low' })),
    async warm() {}, async shutdown() {}, async releaseSession() {},
    async loadSession(options) {
      current = session(options.model ?? 'small', options.reasoning ?? null);
      return current;
    },
    async newSession() { throw new Error('unused'); },
  } as AgentRuntime);
});
afterEach(() => clearAllSessions());
after(() => { unregisterRuntime(runtimeId); closeDb(); });
beforeEach(() => {
  sent = []; switched = []; events = []; failSwitch = false;
  saveNode({ id, workspace_id: 'pending-ws', tree_id: 'pending-tree', kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
  getDb().prepare("UPDATE nodes SET runtime_id=?, model_id='small', reasoning='low', acp_session_id='native-pending-model', pending_model_change=NULL WHERE id=?").run(runtimeId, id);
  getDb().prepare('DELETE FROM turns WHERE node_id=?').run(id);
  activeTurnRow(id, 'pending-tool-turn', 'a-pending-tool-turn');
  current = session();
  registerSession(current, null, chatOwner(id));
  hub = new ChatHub({ workspaceIdForNode: () => 'pending-ws', lookupDurableTurn: () => null,
    persistence: { begin() {}, checkpoint() {}, finalize() {} } });
  hub.configureModelTurn({ hasPending: hasPendingChatModel, apply: (node, value, owner, isCurrent) => applyPendingChatModel(node, value, owner, restore, isCurrent) });
  hub.subscribeBackground({ includeForeground: true, close() {}, send(_node, event) { events.push(event); } });
});

const change = (key: 'chat.model' | 'chat.reasoning', expected: string, value: string) =>
  applyChatModelChange({ key, expected, value }, id);
async function send(turnId: string, wake = false) {
  const args = { chatId: id, nodeId: id, turnId, text: 'Go', session: current };
  const started = wake ? await hub.startRequestedSelfTurn(args) : await hub.startTurn({ ...args, humanOrigin: true });
  await started.done;
  return started;
}

test('two tool calls merge their pending selection; the next user send preserves turn identities', async () => {
  assert.equal((await change('chat.model', 'small', 'large')).status, 'applied');
  assert.equal((await change('chat.reasoning', 'low', 'high')).status, 'applied');
  assert.equal(current.currentModelId, 'small');
  const read = await chatSettingsTool('read_settings', { nodeId: id }, { query: 'chat.model' });
  assert.equal(JSON.parse(read.content[0].text).settings[0].value, 'large');
  const started = await send('person-next');
  assert.deepEqual(sent.map(({ model, effort }) => ({ model, effort })), [{ model: 'large', effort: 'high' }]);
  assert.equal(sent[0].input?.turnId, 'person-next');
  assert.equal(sent[0].input?.assistantMessageId, started.assistantId);
  assert.equal(pendingChatModel(getNode(id)!), null);
});

test('a wake consumes the pending choice with no renderer and a model-only change uses setModel', async () => {
  await change('chat.model', 'small', 'large');
  await send('wake-next', true);
  assert.deepEqual(switched, ['large']);
  assert.equal(sent[0].model, 'large');
  assert.equal(getNode(id)?.model_id, 'large');
});

test('a queued message uses the selection after the running turn releases the session', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void;
  const sending = new Promise<void>(resolve => { entered = resolve; });
  const originalSend = current.send.bind(current);
  let first = true;
  current.send = async function* (text, input) {
    if (first) {
      first = false;
      entered();
      await gate;
    }
    yield* originalSend(text, input);
  };
  const running = await hub.startTurn({ chatId: id, nodeId: id, turnId: 'running', text: 'First', session: current, humanOrigin: true });
  await sending;
  await change('chat.model', 'small', 'large');
  const queued = hub.startRequestedSelfTurn({ chatId: id, nodeId: id, turnId: 'queued', text: 'Second', session: current });
  assert.deepEqual(switched, []);
  release();
  await running.done;
  await (await queued).done;
  assert.deepEqual(sent.map(value => value.model), ['small', 'large']);
});

test('application waits for the same restore lock the model picker holds', async () => {
  await change('chat.model', 'small', 'large');
  const unlock = await acquireSessionRestoreLock(id);
  const started = await hub.startTurn({ chatId: id, nodeId: id, turnId: 'locked', text: 'Go', session: current });
  assert.deepEqual(switched, []);
  unlock();
  await started.done;
  assert.deepEqual(switched, ['large']);
});

test('a cancelled turn waiting for restoration cannot consume the next turn selection', async () => {
  await change('chat.model', 'small', 'large');
  const unlock = await acquireSessionRestoreLock(id);
  const stopped = await hub.startTurn({ chatId: id, nodeId: id, turnId: 'stopped', text: 'Go', session: current });
  hub.cancel(id, 'stopped');
  unlock();
  await stopped.done;
  assert.equal(sent.length, 0);
  assert.equal(pendingChatModel(getNode(id)!)?.modelId, 'large');
  await send('after-stopped');
  assert.equal(sent[0].model, 'large');
});

test('the user picker replaces the pending choice and later agent calls cannot overwrite it', async () => {
  await change('chat.model', 'small', 'large');
  const unlock = await acquireSessionRestoreLock(id);
  try { await queueChatModelChange(getNode(id)!, { modelId: 'user-pick' }, 'user'); }
  finally { unlock(); }
  assert.equal((await change('chat.model', 'user-pick', 'large')).status, 'conflict');
  await send('picker-next', true);
  assert.equal(sent[0].model, 'user-pick');
});

test('a failed switch is cleared and warns once while both turns still answer on the previous model', async () => {
  await change('chat.model', 'small', 'large');
  failSwitch = true;
  await send('failed-switch');
  await send('after-failure');
  assert.deepEqual(sent.map(value => value.model), ['small', 'small']);
  assert.equal(events.filter(event => event.event === 'warning').length, 1);
  assert.equal(events.filter(event => event.event === 'done').length, 2);
  assert.equal(pendingChatModel(getNode(id)!), null);
});

test('disconnect and database reopen keep the selection until a prompt consumes it', async () => {
  const detach = hub.subscribe(id, { send() {}, close() {} });
  await change('chat.model', 'small', 'large');
  detach();
  closeDb();
  initDb();
  assert.equal(pendingChatModel(getNode(id)!)?.modelId, 'large');
  await send('reconnected');
  assert.equal(sent[0].model, 'large');
});

test('a picker response keeps the running binding separate and choosing it again clears pending', async () => {
  await queueChatModelChange(getNode(id)!, { modelId: 'large', reasoning: 'high' }, 'user');
  assert.deepEqual(chatModelSelectionResponse(getNode(id)!), {
    currentModelId: 'small', reasoning: 'low',
    pendingModelChange: { runtimeId, modelId: 'large', reasoning: 'high', source: 'user' },
  });
  await queueChatModelChange(getNode(id)!, { modelId: 'small' }, 'user');
  assert.equal(pendingChatModel(getNode(id)!)?.reasoning, 'high');
  await queueChatModelChange(getNode(id)!, { reasoning: 'low' }, 'user');
  assert.deepEqual(chatModelSelectionResponse(getNode(id)!), {
    currentModelId: 'small', reasoning: 'low', pendingModelChange: null,
  });
  await send('same-selection');
  assert.deepEqual(switched, []);
});

for (const accepted of [true, false]) test(`a ${accepted ? 'successful' : 'rejected'} steer retains a deferred selection without a runtime switch`, async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void;
  const streaming = new Promise<void>(resolve => { entered = resolve; });
  const delivered: string[] = [];
  current.steer = async text => {
    delivered.push(text);
    return accepted ? { accepted: true, pending: true } : { accepted: false, reason: 'invisible' };
  };
  current.send = async function* () {
    yield { kind: 'chunk', text: 'Working' };
    entered();
    await gate;
    yield { kind: 'turn_end', stopReason: 'end_turn' };
  };
  const started = await hub.startTurn({ chatId: id, nodeId: id, turnId: 'steer-current', text: 'Go', session: current });
  await streaming;
  try {
    await queueChatModelChange(getNode(id)!, { modelId: 'large' }, 'user');
    assert.equal((await hub.steer(id, 'Keep going')).accepted, accepted);
    assert.deepEqual(delivered, ['Keep going']);
    assert.deepEqual(switched, []);
    assert.equal(pendingChatModel(getNode(id)!)?.modelId, 'large');
    assert.equal(hub.activeOwnerTurnId(id), 'steer-current');
  } finally {
    release();
    await started.done;
  }
});

test('invalid runtime models/efforts and non-user turns cannot write a pending selection', async () => {
  assert.equal((await change('chat.model', 'small', 'other-runtime-model')).status, 'invalid');
  assert.equal((await change('chat.reasoning', 'low', 'max')).status, 'invalid');
  getDb().prepare("UPDATE turns SET assistant_message_id='self-pending' WHERE turn_id='pending-tool-turn'").run();
  const result = await chatSettingsTool('update_settings', { nodeId: id }, { changes: [{ key: 'chat.model', expected: 'small', value: 'large' }] });
  assert.equal(result.isError, true);
  assert.equal(pendingChatModel(getNode(id)!), null);
});
