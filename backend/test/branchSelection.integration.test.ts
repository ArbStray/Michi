import { isolatedIntegrationDataDir, resetIntegrationConfig } from './isolatedIntegrationEnvironment';
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { setupMichiRoutes } from '../src/routes/michi';
import { ChatManager } from '../src/services/chatManager';
import { closeDb, getDb, initDb } from '../src/services/db';
import { getNode, saveEdge, saveMessage, saveNode, saveTree, saveWorkspace, updateNodeResumeBinding } from '../src/services/dbRepository';
import { loadAgentConfig, updateAgentConfig } from '../src/services/agentConfig';
import { registerRuntime, unregisterRuntime } from '../src/agents/registry';
import { clearAllSessions } from '../src/agents/sessionRegistry';
import { queueChatModelChange } from '../src/services/chatModelChange';
import type { AgentRuntime, AgentSession, NewAgentSessionOptions } from '../src/agents/types';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime/internal/core/descriptors';

const originalEnv = { ...process.env };
let directory: string;
let server: ReturnType<typeof express.application.listen>;
let base: string;
let starts: Array<{ runtime: string; options: NewAgentSessionOptions }>;

beforeEach(async () => {
  directory = fs.mkdtempSync(path.join(isolatedIntegrationDataDir, 'branch-selection-'));
  process.env.MICHI_DATA_DIR = directory;
  delete process.env.MICHI_CLOUD;
  resetIntegrationConfig();
  closeDb(); initDb(); clearAllSessions(); loadAgentConfig();
  starts = [];
  for (const runtimeId of ['branch-a', 'branch-b']) {
    registerRuntime({
      id: runtimeId, label: runtimeId, descriptor: UNKNOWN_RUNTIME_DESCRIPTOR,
      capabilities: { modes: false, permissions: false, models: true, providerModels: false,
        reasoning: true, supportedReasoningLevels: ['low', 'high'], apiKeys: false,
        warmSessions: false, saveContext: false, spawnBranches: false, nativeResume: false },
      listModels: async () => ['small', 'large'].map(id => ({ id, label: id,
        supportedReasoningLevels: ['low', 'high'], defaultReasoning: 'low' })),
      async warm() {}, async shutdown() {}, async releaseSession() {},
      async newSession(options) {
        starts.push({ runtime: runtimeId, options });
        return { id: options.sessionId!, nativeSessionId: `native-${options.sessionId}`, runtimeId,
          currentModelId: options.model, getHistory: () => [], getPendingAssistant: () => undefined,
          async cancel() {}, async *send() { yield { kind: 'turn_end', stopReason: 'end_turn' }; },
        } as AgentSession;
      },
    } as AgentRuntime);
  }
  updateAgentConfig({ runtime: 'branch-a', modelByRuntime: { 'branch-a': 'small', 'branch-b': 'small' } });
  saveWorkspace({ id: 'ws', name: 'Branch selection', cwd: directory, created_at: 1, updated_at: 1 });
  saveTree({ id: 'tree', workspace_id: 'ws', root_node_id: 'parent', created_at: 1, last_active_at: 1 });
  for (const id of ['parent', 'child']) saveNode({ id, workspace_id: 'ws', tree_id: 'tree',
    parent_node_id: id === 'child' ? 'parent' : null, kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
  updateNodeResumeBinding('parent', { runtime_id: 'branch-a', model_id: 'small', reasoning: 'low', acp_session_id: 'native-parent' });
  saveMessage({ id: 'answer', node_id: 'parent', role: 'assistant', content: 'Inherited answer', seq: 0, created_at: 1 });
  saveMessage({ id: 'later', node_id: 'parent', role: 'assistant', content: 'Beyond the cut', seq: 1, created_at: 3 });
  saveEdge({ id: 'edge', workspace_id: 'ws', source_node_id: 'parent', target_node_id: 'child',
    kind: 'branch', anchor_message_id: 'answer', created_at: 2 });
  const app = express();
  app.use(express.json());
  app.use('/api', setupMichiRoutes(new ChatManager(undefined, directory)));
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterEach(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  clearAllSessions();
  unregisterRuntime('branch-a'); unregisterRuntime('branch-b');
  closeDb(); process.env = { ...originalEnv };
  fs.rmSync(directory, { recursive: true, force: true });
});

async function ensure(body: Record<string, unknown> = {}) {
  return fetch(`${base}/nodes/child/ensure-session`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workspaceId: 'ws', cwd: directory, ...body }) });
}

for (const runtimeId of ['branch-a', 'branch-b']) {
  test(`binds only the child to ${runtimeId} and preserves the exact inherited cut`, async () => {
    const parent = getNode('parent');
    const response = await ensure({ branchSelection: { runtimeId, modelId: 'large', reasoning: 'high' } });
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual(getNode('parent'), parent);
    const child = getNode('child')!;
    assert.deepEqual([child.runtime_id, child.model_id, child.reasoning], [runtimeId, 'large', 'high']);
    assert.equal(starts.length, 1);
    assert.deepEqual([starts[0].runtime, starts[0].options.model, starts[0].options.reasoning], [runtimeId, 'large', 'high']);
    assert.deepEqual(starts[0].options.branchContext?.messages.map(message => message.content), ['Inherited answer']);
    assert.deepEqual(await response.json().then((value: any) => [value.runtimeId, value.modelId, value.reasoning]), [runtimeId, 'large', 'high']);
  });
}

test('rejects an invalid model without binding or starting a runtime', async () => {
  const response = await ensure({ branchSelection: { runtimeId: 'branch-b', modelId: 'missing' } });
  assert.equal(response.status, 400);
  assert.equal(starts.length, 0);
  assert.equal(getNode('child')!.runtime_id, null);
  assert.equal(getNode('parent')!.model_id, 'small');
});

test('retrying a completed branch creation reuses its binding but cannot replace it', async () => {
  const branchSelection = { runtimeId: 'branch-b', modelId: 'large', reasoning: 'high' };
  assert.equal((await ensure({ branchSelection })).status, 200);
  const retry = await ensure({ branchSelection });
  assert.equal(retry.status, 200, await retry.clone().text());
  assert.equal(starts.length, 1);
  assert.equal((await ensure({ branchSelection: { ...branchSelection, modelId: 'small' } })).status, 400);
  assert.equal(getNode('child')!.model_id, 'large');
});

test('rejects unsupported effort and malformed selection', async () => {
  for (const branchSelection of [
    { runtimeId: 'branch-a', modelId: 'small', reasoning: 'max' },
    { runtimeId: 'branch-a', reasoning: 'low' },
    { runtimeId: 'missing', modelId: 'small' },
  ]) assert.equal((await ensure({ branchSelection })).status, 400);
  assert.equal(starts.length, 0);
});

test('a streaming parent lends its pending selection without consuming it', async () => {
  getDb().prepare("UPDATE nodes SET status='streaming' WHERE id='parent'").run();
  await queueChatModelChange(getNode('parent')!, { modelId: 'large', reasoning: 'high' }, 'user');
  const parent = getNode('parent');
  // A renderer can still have the parent's pre-change binding.
  const response = await ensure({ runtimeId: 'branch-a', modelId: 'small', reasoning: 'low' });
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual([getNode('child')!.model_id, getNode('child')!.reasoning], ['large', 'high']);
  assert.deepEqual(getNode('parent'), parent);
});

test('an explicit branch selection wins over a parent pending change', async () => {
  await queueChatModelChange(getNode('parent')!, { modelId: 'large', reasoning: 'high' }, 'user');
  const pending = getNode('parent')!.pending_model_change;
  const response = await ensure({ branchSelection: { runtimeId: 'branch-b', modelId: 'small', reasoning: 'low' } });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(getNode('child')!.runtime_id, 'branch-b');
  assert.equal(getNode('child')!.model_id, 'small');
  assert.equal(getNode('parent')!.pending_model_change, pending);
});

test('a wrong workspace cannot apply a branch selection', async () => {
  const response = await ensure({ workspaceId: 'other', branchSelection: { runtimeId: 'branch-b', modelId: 'large' } });
  assert.equal(response.status, 409);
  assert.equal(starts.length, 0);
  assert.equal(getNode('child')!.runtime_id, null);
});

test('a cross-workspace parent cannot lend its selection', async () => {
  saveWorkspace({ id: 'other', name: 'Other', created_at: 1, updated_at: 1 });
  getDb().prepare("UPDATE nodes SET workspace_id='other' WHERE id='parent'").run();
  const response = await ensure({ branchSelection: { runtimeId: 'branch-b', modelId: 'large' } });
  assert.equal(response.status, 409);
  assert.equal(starts.length, 0);
});
