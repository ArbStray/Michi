import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { closeDb, initDb, getDb } from '../src/services/db';
import { beginTurn, checkpointTurn, saveMessage, saveNode, saveWorkspace } from '../src/services/dbRepository';
import { setupModelPickerRoutes } from '../src/routes/modelPicker';
import { modelPickerUsage, readModelPickerPreferences, writeModelPickerPreferences } from '../src/services/modelPicker';
import { createDurableTurn, modelPickerKey } from 'michi-shared';

const oldCloud = process.env.MICHI_CLOUD;
const oldData = process.env.MICHI_DATA_DIR;
const oldKey = process.env.MICHI_ENCRYPTION_KEY;
let temp: string;
const now = Date.now();
beforeEach(() => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-picker-'));
  process.env.MICHI_DATA_DIR = temp;
  process.env.MICHI_CLOUD = '1'; process.env.MICHI_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64'); closeDb(); initDb();
  for (const owner of ['alice', 'bob']) {
    saveWorkspace({ id: `ws-${owner}`, owner_user_id: owner, name: owner, created_at: now, updated_at: now });
    saveNode({ id: owner, workspace_id: `ws-${owner}`, kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0,
      runtime_id: 'pi', provider_id: 'google', model_id: 'new-model', created_at: now });
  }
});
afterEach(() => { closeDb(); fs.rmSync(temp, { recursive: true, force: true });
  if (oldData === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = oldData;
  if (oldCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = oldCloud;
  if (oldKey === undefined) delete process.env.MICHI_ENCRYPTION_KEY; else process.env.MICHI_ENCRYPTION_KEY = oldKey; });
function turn(owner: string, id: string, ageDays = 0, metadata: Record<string, unknown> = {}, user = true) {
  const at = now - ageDays * 86_400_000;
  if (user) saveMessage({ id: `${id}-u`, node_id: owner, role: 'user', content: 'A question', metadata: JSON.stringify(metadata), seq: 0, created_at: at });
  saveMessage({ id: `${id}-a`, node_id: owner, role: 'assistant', content: 'A reply', seq: 1, created_at: at });
  getDb().prepare(`INSERT INTO turns (turn_id, node_id, user_message_id, assistant_message_id, status, started_at, updated_at)
    VALUES (?, ?, ?, ?, 'completed', ?, ?)`).run(id, owner, user ? `${id}-u` : null, `${id}-a`, at, at);
}

test('usage counts only this owner’s person turns in 60 days, retaining snapshotted provider/model', () => {
  const selection = { runtime: 'pi', provider: 'deepseek', model: 'old-model' };
  turn('alice', 'a1', 1, { modelSelection: selection });
  turn('alice', 'a2', 59, { modelSelection: selection });
  turn('alice', 'old', 61, { modelSelection: selection });
  turn('alice', 'self', 1, {}, false);
  turn('alice', 'scheduled', 1, { scheduledJobId: 'job' });
  turn('alice', 'relayed', 1, { threadMessage: { fromNodeId: 'other' } });
  turn('bob', 'b1', 1, { modelSelection: selection });
  assert.deepEqual(modelPickerUsage(getDb(), 'alice', now), [{ ...selection, count: 2 }]);
  assert.deepEqual(modelPickerUsage(getDb(), 'bob', now), [{ ...selection, count: 1 }]);
});

test('pins, shortcut slots and individual effort writes survive rereads and stay owner-scoped', () => {
  const model = { runtime: 'pi', provider: 'google', model: 'gemini' };
  writeModelPickerPreferences(getDb(), { pins: [model], slots: [null, model] }, 'alice');
  writeModelPickerPreferences(getDb(), { effort: { model, level: 'high' } }, 'alice');
  assert.deepEqual(readModelPickerPreferences(getDb(), 'alice'), { pins: [model], slots: [null, model], efforts: { [modelPickerKey(model)]: 'high' } });
  assert.deepEqual(readModelPickerPreferences(getDb(), 'bob'), { pins: [], slots: [], efforts: {} });
});

test('HTTP authentication, owner isolation, preference validation, and no owner override', async () => {
  turn('alice', 'a1'); turn('bob', 'b1'); turn('bob', 'b2');
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { const owner = req.header('x-test-owner'); if (owner) req.user = { id: owner, email: `${owner}@example.test` }; next(); });
  app.use('/api', setupModelPickerRoutes());
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/agent/model-picker`;
  try {
    assert.equal((await fetch(base)).status, 401);
    const response = await fetch(`${base}?owner=bob`, { headers: { 'x-test-owner': 'alice' } });
    const data = await response.json() as { usage: Array<{ count: number }> };
    assert.equal(response.status, 200); assert.equal(data.usage[0].count, 1);
    const model = { runtime: 'pi', provider: 'google', model: 'gemini' };
    const put = (body: unknown) => fetch(base, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'x-test-owner': 'alice' }, body: JSON.stringify(body) });
    assert.equal((await put({ pins: [model] })).status, 200);
    assert.equal((await put({ owner: 'bob', pins: [] })).status, 400);
    assert.equal((await put({ effort: { model, level: 'infinite' } })).status, 400);
    assert.equal((await put({ slots: Array(6).fill(null) })).status, 400);
    assert.deepEqual(readModelPickerPreferences(getDb(), 'bob').pins, []);
  } finally { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())); }
});

// The snapshot must remain the turn's selection after a later model switch.
test('turn admission snapshots its model and checkpoints do not rewrite its attribution', () => {
  const snapshot = createDurableTurn({ turnId: 'snapshot', assistantId: 'snapshot-a', nodeId: 'alice',
    workspaceId: 'ws-alice', displayUserText: 'Question', startedAt: now });
  beginTurn(snapshot);
  getDb().prepare("UPDATE nodes SET model_id = 'later-model', provider_id = 'deepseek' WHERE id = 'alice'").run();
  checkpointTurn(snapshot);
  assert.deepEqual(modelPickerUsage(getDb(), 'alice', now), [{ runtime: 'pi', provider: 'google', model: 'new-model', count: 1 }]);
});

test('cached runtime catalogs report provider readiness for the requesting owner only', async () => {
  const { setupAgentRoutes } = await import('../src/routes/agent');
  const { registerRuntime } = await import('../src/agents/registry');
  const { FileRuntimeCatalogCache } = await import('../src/agents/runtimeModelCache');
  const { UNKNOWN_RUNTIME_DESCRIPTOR } = await import('michi-runtime/internal/core/descriptors');
  const { setUserProviderKey } = await import('../src/services/userKeys');
  const providers = ['google', 'deepseek'].map(id => ({ id, label: id, keyLabel: 'Key', envVars: [], defaultModel: 'm', supportsReasoning: true }));
  const cache = new FileRuntimeCatalogCache(path.join(temp, 'catalogs'));
  const capabilities = { modes: false, permissions: false, models: true, providerModels: true, reasoning: false,
    supportedReasoningLevels: [], apiKeys: true, warmSessions: false, saveContext: false, spawnBranches: false, nativeResume: false };
  registerRuntime(({ id: 'picker-providers', label: 'Test providers', descriptor: UNKNOWN_RUNTIME_DESCRIPTOR, capabilities,
    async warm() {}, async releaseSession() {}, async shutdown() {},
    async newSession() { throw new Error('No runtime may start in this test'); },
    async listProviders() { return providers; }, async verifyProviderKey() { return { ok: true }; }, async listModels() { return [{ id: 'm' }]; },
  }) as Parameters<typeof registerRuntime>[0]);
  cache.saveCatalog('picker-providers', { providers, models: [{ id: 'm' }] }, 'google');
  setUserProviderKey('alice', 'google', 'test-only-never-sent');
  setUserProviderKey('bob', 'deepseek', 'test-only-never-sent');
  const app = express();
  app.use((req, _res, next) => { req.user = { id: req.header('x-test-owner')!, email: 'test@example.test' }; next(); });
  app.use('/api', setupAgentRoutes({ catalogCache: cache }));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/agent/runtime-catalog?runtime=picker-providers&provider=google`;
  try {
    for (const owner of ['alice', 'bob']) {
      const response = await fetch(url, { headers: { 'x-test-owner': owner } });
      const body = await response.json() as { providers: Array<{ id: string; hasKey: boolean }> };
      assert.equal(response.status, 200);
      assert.deepEqual(body.providers.map(p => [p.id, p.hasKey]), [['google', owner === 'alice'], ['deepseek', owner === 'bob']]);
    }
    assert.equal(cache.loadCatalog('picker-providers', 'google')?.providers.some(p => 'hasKey' in p), false);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});
