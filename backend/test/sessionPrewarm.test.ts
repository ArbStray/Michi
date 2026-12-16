import { isolatedIntegrationDataDir, resetIntegrationConfig } from './isolatedIntegrationEnvironment';
import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime';
import type { AgentRuntime, AgentSession, LoadAgentSessionOptions } from '../src/agents/types';
import { registerRuntime } from '../src/agents/registry';
import { clearAllSessions, dropSession, peekLiveSession, registerSession } from '../src/agents/sessionRegistry';
import { chatHub } from '../src/agents/chatHub';
import { chatOwner, runOwner } from './helpers/owners';
import { setupMichiRoutes } from '../src/routes/michi';
import { ChatManager } from '../src/services/chatManager';
import { closeDb, getDb, initDb } from '../src/services/db';
import { getNode } from '../src/services/dbRepository';
import { loadAgentConfig, updateAgentConfig } from '../src/services/agentConfig';
import { LOCAL_AGENT_OWNER_ID } from '../src/services/agentOwner';
import { pauseMichi, resumeMichi } from '../src/services/michiPause';
import { NativeResumeUnavailableError } from '../src/services/nativeResume';
import { AgentDefinitionService } from '../src/services/agentDefinitionService';

const originalEnv = { ...process.env };
let directory: string;
let server: ReturnType<typeof express.application.listen>;
let base: string;
let manager: ChatManager;
let runtime: AgentRuntime;
let loads: LoadAgentSessionOptions[];
let releases: string[];
let loadGate: (() => Promise<void>) | undefined;
let loadError: Error | undefined;
let fresh: number;

function session(id: string, alive = true, options?: LoadAgentSessionOptions): AgentSession {
  return {
    id, runtimeId: 'prewarm-test', nativeSessionId: 'native-original', currentModelId: options?.model ?? 'original-model',
    runtimeProfileHash: options?.profileHash, owner: chatOwner(id), isAlive: () => alive,
    getHistory: () => [], getPendingAssistant: () => undefined, async *send() {}, cancel() {},
  };
}

beforeEach(async () => {
  directory = fs.mkdtempSync(path.join(isolatedIntegrationDataDir, 'prewarm-'));
  process.env.MICHI_DATA_DIR = directory;
  delete process.env.MICHI_CLOUD;
  resetIntegrationConfig();
  closeDb(); initDb(); clearAllSessions(); loadAgentConfig();
  resumeMichi(LOCAL_AGENT_OWNER_ID);
  loads = []; releases = []; fresh = 0; loadGate = undefined; loadError = undefined;
  runtime = {
    id: 'prewarm-test', label: 'Prewarm test', descriptor: UNKNOWN_RUNTIME_DESCRIPTOR,
    capabilities: { modes: false, permissions: true, models: false, providerModels: false,
      reasoning: false, supportedReasoningLevels: [], apiKeys: false, warmSessions: false,
      saveContext: false, spawnBranches: false, nativeResume: true },
    async warm() {}, async shutdown() {},
    async newSession() { fresh++; return session('node'); },
    async loadSession(options) {
      loads.push(options);
      await loadGate?.();
      if (loadError) throw loadError;
      return session(options.sessionId, true, options);
    },
    async releaseSession(id) { releases.push(id); dropSession(id); },
  };
  registerRuntime(runtime);
  updateAgentConfig({ runtime: runtime.id });
  getDb().prepare("INSERT INTO workspaces (id,name,cwd,created_at,updated_at) VALUES ('ws','Test',?,1,1)").run(directory);
  getDb().prepare(`INSERT INTO nodes (id,workspace_id,kind,status,created_at,runtime_id,acp_session_id,model_id,permission_mode)
    VALUES ('node','ws','chat','idle',1,'prewarm-test','native-original','original-model','trust')`).run();
  getDb().exec(`CREATE TEMP TABLE permission_writes (node_id TEXT);
    CREATE TEMP TRIGGER count_permission_writes AFTER UPDATE OF permission_mode ON nodes
    BEGIN INSERT INTO permission_writes VALUES (NEW.id); END;`);
  manager = new ChatManager(undefined, directory);
  const app = express();
  app.use(express.json());
  app.use('/api', setupMichiRoutes(manager));
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  clearAllSessions(); closeDb(); process.env = { ...originalEnv };
  fs.rmSync(directory, { recursive: true, force: true });
});

async function post(route: string, body = {}) {
  const response = await fetch(`${base}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(response.status, 200, await response.clone().text());
  return response.json() as Promise<Record<string, unknown>>;
}
const warm = () => post('/nodes/node/prewarm-session', {
  workspaceId: 'other-workspace', ownerUserId: 'other-owner', permissionMode: 'yolo', modelId: 'ignored-model', temporary: true,
});
const ensure = () => post('/nodes/node/ensure-session', { workspaceId: 'ws', cwd: directory, permissionMode: 'trust' });

test('prewarms an exact binding without changing the node, then ensure and load reuse it live', async () => {
  const before = getNode('node');
  assert.deepEqual(await warm(), { ok: true, prewarmed: true, reason: 'restored' });
  assert.equal(getNode('node')?.permission_mode, 'trust');
  assert.equal(getNode('node')?.model_id, before?.model_id);
  assert.equal(getNode('node')?.acp_session_id, before?.acp_session_id);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM permission_writes').get()!.n, 0);
  assert.equal((await ensure()).resumeStrategy, 'live');
  assert.equal((await post('/chats/node/load', { workspaceId: 'ws', cwd: directory })).ok, true);
  assert.equal(loads.length, 1);
  assert.equal(loads[0].workspaceId, 'ws');
  assert.equal(loads[0].ownerUserId, LOCAL_AGENT_OWNER_ID);
  assert.equal(loads[0].model, 'original-model');
  assert.equal(loads[0].hostMcpOnly, undefined);
  assert.equal(fresh, 0);
  assert.deepEqual(releases, []);
});

for (const route of ['ensure', 'load']) {
  test(`${route} replaces an exited process instead of returning it as live`, async () => {
    registerSession(session('node', false), LOCAL_AGENT_OWNER_ID, chatOwner('node'));
    if (route === 'ensure') assert.equal((await ensure()).resumeStrategy, 'exact');
    else await post('/chats/node/load', { workspaceId: 'ws', cwd: directory });
    assert.equal(loads.length, 1);
    assert.deepEqual(releases, ['node']);
  });
}

test('a send arriving during prewarm waits for the restore and opens one process', async () => {
  let entered!: () => void;
  let finish!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  loadGate = () => { entered(); return pending; };
  const warming = warm();
  await started;
  const sending = ensure();
  finish();
  assert.equal((await warming).prewarmed, true);
  assert.equal((await sending).resumeStrategy, 'live');
  assert.equal(loads.length, 1);
  assert.equal(fresh, 0);
});

test('a failed prewarm is silent, rate limited, and does not block a later send', async () => {
  loadError = new Error('test resume failed');
  assert.deepEqual(await warm(), { ok: true, prewarmed: false, reason: 'failed' });
  assert.deepEqual(await warm(), { ok: true, prewarmed: false, reason: 'rate_limited' });
  loadError = undefined;
  assert.equal((await ensure()).resumeStrategy, 'exact');
  assert.equal(loads.length, 2);
});

test('prewarm never reconstructs when a native session is unavailable', async () => {
  loadError = new NativeResumeUnavailableError('gone');
  assert.equal((await warm()).prewarmed, false);
  assert.equal(fresh, 0);
  assert.equal(getNode('node')?.acp_session_id, 'native-original');
  assert.equal(getNode('node')?.permission_mode, 'trust');
});

test('the server permits another attempt after 30 seconds and replaces exited processes', async () => {
  let clock = 1_000_000;
  assert.equal((await manager.prewarmNativeSession('node', LOCAL_AGENT_OWNER_ID, () => clock)).prewarmed, true);
  registerSession(session('node', false), LOCAL_AGENT_OWNER_ID, chatOwner('node'));
  clock += 29_999;
  assert.equal((await manager.prewarmNativeSession('node', LOCAL_AGENT_OWNER_ID, () => clock)).reason, 'rate_limited');
  clock++;
  assert.equal((await manager.prewarmNativeSession('node', LOCAL_AGENT_OWNER_ID, () => clock)).prewarmed, true);
  assert.equal(loads.length, 2);
  assert.deepEqual(releases, ['node']);
  assert.equal((await ensure()).resumeStrategy, 'live');
});

for (const modelId of ['original-model', null]) {
  test(`a primary Agent keeps its profile and ${modelId ?? 'default model'} binding through prewarm and ensure`, async () => {
    getDb().prepare("UPDATE nodes SET acp_session_id=NULL, model_id=NULL WHERE id='node'").run();
    const service = new AgentDefinitionService();
    const draft = await service.create(LOCAL_AGENT_OWNER_ID, {
      version: 1, scope: 'workspace', workspaceId: 'ws', name: 'Reviewer', description: 'Review', instructions: 'Review.',
      runtimeProfile: { version: 1, runtimeId: runtime.id, providerId: null, modelId, reasoning: null, modeId: null },
      fallbackChain: [], toolRefs: [], skillRefs: [], mcpServerRefs: [], permissionPolicy: null,
      contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true,
        allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 10_000 }, defaultRunTtlMs: null,
    } as never, 'reviewer');
    await service.enable(LOCAL_AGENT_OWNER_ID, draft.id, 'enable-reviewer');
    const binding = await manager.resolvePrimaryAgentBinding({ ownerUserId: LOCAL_AGENT_OWNER_ID, workspaceId: 'ws', nodeId: 'node', definitionId: draft.id });
    getDb().prepare("UPDATE nodes SET acp_session_id='native-original', model_id=? WHERE id='node'").run(modelId);
    assert.equal((await warm()).prewarmed, true);
    assert.equal(loads[0].profileHash, binding?.profileHash);
    assert.equal(peekLiveSession('node')?.runtimeProfileHash, binding?.profileHash);
    assert.equal(getNode('node')?.model_id, modelId);
    assert.equal((await ensure()).resumeStrategy, 'live');
    assert.equal(loads.length, 1);
  });
}

test("a person's composer restores the chat while Michi's background work is paused", async () => {
  pauseMichi(LOCAL_AGENT_OWNER_ID, null);
  assert.equal((await manager.prewarmNativeSession('node', LOCAL_AGENT_OWNER_ID)).prewarmed, true);
  assert.equal(loads.length, 1);
});

const refusals: [string, (t: TestContext) => void][] = [
  ['live', () => registerSession(session('node'), LOCAL_AGENT_OWNER_ID, chatOwner('node'))],
  ['busy', (t) => { t.mock.method(chatHub, 'isBusy', () => true); }],
  ['runtime cleanup', (t) => { t.mock.method(chatHub, 'isOwnerTurnActive', () => true); }],
  ['cloud', () => { process.env.MICHI_CLOUD = '1'; }],
  ['archived', () => { getDb().prepare("UPDATE nodes SET status='archived' WHERE id='node'").run(); }],
  ['trashed', () => { getDb().prepare("UPDATE nodes SET deleted_at=1 WHERE id='node'").run(); }],
  ['workspace archived', () => { getDb().prepare("UPDATE workspaces SET archived_at=1 WHERE id='ws'").run(); }],
  ['check-in', () => { getDb().prepare("UPDATE nodes SET id='n-cmph-test' WHERE id='node'").run(); }],
  ['maintenance', () => { getDb().prepare("UPDATE nodes SET maintenance_job_id='job' WHERE id='node'").run(); }],
  ['Agent Run owner', () => { registerSession({ ...session('node'), owner: runOwner('run', 'node') }, LOCAL_AGENT_OWNER_ID, runOwner('run', 'node')); }],
  ['no load', () => { runtime.loadSession = undefined; }],
  ['no native capability', () => { runtime.capabilities.nativeResume = false; }],
  ['no native binding', () => { getDb().prepare("UPDATE nodes SET acp_session_id=NULL WHERE id='node'").run(); }],
  ['native resume disabled', () => { updateAgentConfig({ nativeResumeByRuntime: { [runtime.id]: false } }); }],
  ['different binding signature', () => { getDb().prepare("UPDATE nodes SET runtime_id='kiro',runtime_engine='v2' WHERE id='node'").run(); registerRuntime({ ...runtime, id: 'kiro', nativeEngine: 'v3' }); }],
];

for (const [name, arrange] of refusals) {
  test(`refuses ${name} without changing runtime state or permission mode`, async (t) => {
    arrange(t);
    const id = name === 'check-in' ? 'n-cmph-test' : 'node';
    assert.equal((await manager.prewarmNativeSession(id, LOCAL_AGENT_OWNER_ID)).prewarmed, false);
    assert.deepEqual(loads, []);
    assert.deepEqual(releases, []);
    assert.equal(fresh, 0);
    assert.equal(getNode(id)?.permission_mode, 'trust');
    assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM permission_writes').get()!.n, 0);
  });
}
