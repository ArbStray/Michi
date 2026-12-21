import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { once } from 'node:events';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime/internal/core/descriptors';
import type { AgentRuntime } from '../src/agents/types';
import { registerRuntime, unregisterRuntime } from '../src/agents/registry';
import { closeDb, initDb } from '../src/services/db';
import { saveWorkspace, saveNode } from '../src/services/dbRepository';
import { setupBotRoutes } from '../src/routes/bots';
import { setupPersistenceRoutes } from '../src/routes/persistence';
import { setupMichiRoutes } from '../src/routes/michi';
import { ChatManager } from '../src/services/chatManager';
import { updateAgentConfig } from '../src/services/agentConfig';
import type { BotDto } from 'michi-shared';

let dir: string, base: string, server: Server;
const oldCloud = process.env.MICHI_CLOUD, oldDir = process.env.MICHI_DATA_DIR;
const input = { name: 'Builder', role: 'Build', shape: 'hex', color: 'c1', runtime: { runtimeId: 'bots-routes', modelId: 'small' },
  permissionTier: 'ask', memoryMode: 'own', defaultWorkspaceId: 'ws', readExclusions: [] };
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-bots-routes-'));
  process.env.MICHI_DATA_DIR = dir; process.env.MICHI_CLOUD = '1';
  closeDb(); initDb();
  saveWorkspace({ id: 'ws', name: 'Workspace', cwd: '/tmp', owner_user_id: 'alice', created_at: 1, updated_at: 1 });
  registerRuntime({ id: 'bots-routes', label: 'Routes', descriptor: UNKNOWN_RUNTIME_DESCRIPTOR,
    capabilities: { providerModels: false },
    listModels: async () => [{ id: 'small', label: 'Small' }],
  } as unknown as AgentRuntime);
  updateAgentConfig({ runtime: 'bots-routes', modelByRuntime: { 'bots-routes': 'small' } }, 'alice');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const id = req.header('x-user') ?? 'alice';
    if (id !== 'anonymous') req.user = { id } as NonNullable<typeof req.user>;
    next();
  });
  app.use('/api', setupBotRoutes());
  app.use('/api', setupPersistenceRoutes());
  app.use('/api', setupMichiRoutes(new ChatManager(undefined, '/tmp')));
  server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
afterEach(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  unregisterRuntime('bots-routes');
  closeDb(); fs.rmSync(dir, { recursive: true, force: true });
  if (oldCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = oldCloud;
  if (oldDir === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = oldDir;
});
const request = (url: string, method = 'GET', body?: unknown, user = 'alice') => fetch(base + url, {
  method, headers: { 'content-type': 'application/json', 'x-user': user }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
async function create(): Promise<BotDto> {
  const response = await request('/bots', 'POST', input);
  assert.equal(response.status, 201);
  return (await response.json() as { bot: BotDto }).bot;
}

test('strict bodies, CAS, archive, builtin first use, and owner isolation', async () => {
  assert.equal((await request('/bots', 'POST', { ...input, ownerUserId: 'bob' })).status, 400);
  assert.equal((await request('/bots', 'POST', { ...input, name: '' })).status, 400);
  assert.equal((await request('/bots', 'GET', undefined, 'anonymous')).status, 401);
  const bot = await create();
  assert.equal((await request('/bots', 'POST', input)).status, 409);
  // Create takes the same memory field Save does.
  const remembering = await request('/bots', 'POST', { ...input, name: 'Rememberer', memory: 'Phone web only.' });
  assert.equal(remembering.status, 201);
  assert.equal((await remembering.json() as { bot: BotDto }).bot.memory, 'Phone web only.');
  assert.equal((await request('/bots', 'POST', { ...input, name: 'Too much', memory: 'x'.repeat(8001) })).status, 400);
  assert.equal((await request('/bots/missing', 'PATCH', { expectRevision: 1 })).status, 404);
  assert.equal((await request(`/bots/${bot.id}`, 'PATCH', { expectRevision: 1, role: 'x' }, 'bob')).status, 404);
  assert.equal((await request(`/bots/${bot.id}`, 'PATCH', { expectRevision: 9 })).status, 409);
  assert.equal((await request(`/bots/${bot.id}`, 'PATCH', { expectRevision: '1' })).status, 400);
  assert.equal((await request(`/bots/${bot.id}`, 'PATCH', { expectRevision: 1, role: 'new' })).status, 200);
  const listed = await request('/bots');
  assert.equal(listed.status, 200);
  assert.equal((await listed.json() as { bots: BotDto[] }).bots.filter(b => b.builtin).length, 1);
  assert.deepEqual(await (await request('/bots', 'GET', undefined, 'bob')).json(), { bots: [] });
  const binding = await request(`/bot-nodes/${bot.mainNodeId}`);
  assert.deepEqual(await binding.json(), { binding: { botId: bot.id, role: 'main', task: null } });
  assert.equal((await request(`/bot-nodes/${bot.mainNodeId}`, 'GET', undefined, 'bob')).status, 404);
  assert.equal((await request('/bot-nodes/missing')).status, 404);
  assert.equal((await request(`/bots/${bot.id}/archive`, 'POST', {}, 'bob')).status, 404);
  assert.equal((await request(`/bots/${bot.id}/archive`, 'POST', {})).status, 200);
});

test('all chat settings entry points return the Bot settings conflict while ordinary permissions remain editable', async () => {
  const bot = await create();
  for (const [url, method, body] of [
    [`/nodes/${bot.mainNodeId}/permissions`, 'PUT', { mode: 'yolo' }],
    [`/chats/${bot.mainNodeId}/set-model`, 'POST', { modelId: 'large' }],
    [`/chats/${bot.mainNodeId}/set-model`, 'POST', { modelId: 'large', defer: true }],
    [`/chats/${bot.mainNodeId}/set-mode`, 'POST', { modeId: 'other' }],
    [`/chats/${bot.mainNodeId}/execute-command`, 'POST', { command: 'model', args: { value: 'large' } }],
    [`/nodes/${bot.mainNodeId}/ensure-session`, 'POST', { modelId: 'large' }],
    [`/chats/${bot.mainNodeId}/load`, 'POST', { model: 'large', cwd: '/tmp' }],
  ] as const) {
    const response = await request(url, method, body);
    assert.equal(response.status, 409, url);
    assert.deepEqual(await response.json(), { error: 'Change it in Bot settings', code: 'bot_settings' });
  }
  saveNode({ id: 'ordinary', workspace_id: 'ws', kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
  assert.equal((await request('/nodes/ordinary/permissions', 'PUT', { mode: 'yolo' })).status, 200);
  assert.deepEqual(await (await request('/bot-nodes/ordinary')).json(), { binding: null });
});
