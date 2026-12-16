// Must stay first: agentConfig would otherwise read and write ~/.michi/config.json.
import './isolatedConfigDir';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { AcpRegistryAgentView, AcpRegistryJob, AcpRegistryListResponse } from 'michi-shared';
import { ACP_REGISTRY_URL, readReceipt, type AcpAgentReceipt } from 'michi-runtime/internal/adapters/acpRegistry/index';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime/internal/core/descriptors';
import { configureAcpRegistryService, createAcpRegistryService, registryAgentsAllowed, type AcpRegistryService } from '../src/agents/acpRegistryAgents';
import { getRuntime } from '../src/agents/registry';
import { __resetRuntimeManager, clearAllSessions, peekLiveSession } from '../src/agents/sessionRegistry';
import type { AgentRuntime } from '../src/agents/types';
import { setupAcpRegistryRoutes } from '../src/routes/acpRegistry';
import { setupMichiRoutes } from '../src/routes/michi';
import { closeDb, getDb, initDb } from '../src/services/db';
import * as repository from '../src/services/dbRepository';
import type { ChatManager } from '../src/services/chatManager';
import { registerLiveSession } from './helpers/liveSession';

// The ACP Registry service and routes against a fake registry (an
// in-process fetch stub) and a scripted ACP agent; the only listener is the
// test's own on 127.0.0.1.

const DOWNLOAD = 'https://downloads.example.test/fake/v1/fake-agent';
const OTHER_HOST = 'https://elsewhere.example.test/fake/v2/fake-agent';

function agentScript(version: string): string {
  return `#!${process.execPath}
const rl = require('node:readline').createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: {
    protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [{ id: 'login', name: 'Fake Login' }],
    agentInfo: { name: 'fake', version: ${JSON.stringify(version)} } } }) + '\\n');
});
rl.on('close', () => process.exit(0));
`;
}

const sha256 = (data: string | Buffer) => crypto.createHash('sha256').update(data).digest('hex');

function entry(id: string, distribution: Record<string, unknown>, version = '1.0.0'): Record<string, unknown> {
  return { id, name: id === 'fake' ? 'Fake Agent' : id, version, description: `${id} agent`, authors: ['Example'], license: 'MIT', distribution };
}

function document(fakeVersion = '1.0.0', url = DOWNLOAD, data = agentScript(fakeVersion), sha = sha256(data)): Record<string, unknown> {
  return {
    version: '1.0.0',
    agents: [
      entry('fake', { binary: { 'linux-x86_64': { archive: url, cmd: './fake-agent', args: ['acp'], sha256: sha } } }, fakeVersion),
      entry('kiro', { npx: { package: 'kiro@1.0.0' } }),
      entry('claude-acp', { npx: { package: 'claude-acp@1.0.0' } }),
      entry('no-checksum', { binary: { 'linux-x86_64': { archive: DOWNLOAD, cmd: './a' } } }),
      entry('other-platform', { binary: { 'darwin-aarch64': { archive: DOWNLOAD, cmd: './a', sha256: sha } } }),
      entry('python', { uvx: { package: 'python@1.0.0' } }),
    ],
  };
}

interface FakeRuntimeRecord { receipt: AcpAgentReceipt; calls: string[] }

let dataDir: string;
let routes: Record<string, string>;
let fetches: string[];
let active: Set<string>;
let runtimes: FakeRuntimeRecord[];
let service: AcpRegistryService;
let server: Server;
let base: string;

function makeService(allowed = true): AcpRegistryService {
  return createAcpRegistryService({
    dataDir, allowed, platform: 'linux-x86_64', nodeBin: process.execPath, retirePollMs: 5,
    spawnEnv: () => ({ PATH: process.env.PATH ?? '' }),
    fetch: async (url) => {
      fetches.push(url);
      return routes[url] === undefined ? new Response('missing', { status: 404 }) : new Response(routes[url]);
    },
    isTurnActive: (nodeId) => active.has(nodeId),
    createRuntime: (receipt) => {
      const record: FakeRuntimeRecord = { receipt, calls: [] };
      runtimes.push(record);
      return {
        id: `acp-${receipt.id}`, label: receipt.name, capabilities: {}, descriptor: UNKNOWN_RUNTIME_DESCRIPTOR,
        fullAccess: false, userInstalled: true, authState: { signedOut: false },
        checkAvailability: () => ({ available: true }),
        releaseSession: async (id: string) => { record.calls.push(`release ${id}`); },
        shutdown: async () => { record.calls.push('shutdown'); },
      } as unknown as AgentRuntime;
    },
  });
}

async function listen(app: express.Express): Promise<void> {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
}

const json = (method: string, route: string, body?: unknown, headers: Record<string, string> = {}) => fetch(`${base}${route}`, {
  method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

async function list(query = ''): Promise<AcpRegistryListResponse> {
  const response = await json('GET', `/acp-registry${query}`);
  assert.equal(response.status, 200);
  return await response.json() as AcpRegistryListResponse;
}

const agentView = (listing: AcpRegistryListResponse, id: string): AcpRegistryAgentView | undefined => listing.agents.find((agent) => agent.id === id);

async function install(id = 'fake'): Promise<AcpRegistryJob> {
  const response = await json('POST', '/acp-registry/install', { id, confirm: true });
  assert.equal(response.status, 202, await response.clone().text());
  await service.settled(id);
  return (await (await json('GET', `/acp-registry/jobs/${id}`)).json() as { job: AcpRegistryJob }).job;
}

beforeEach(async () => {
  dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'michi-acp-registry-service-')));
  routes = { [ACP_REGISTRY_URL]: JSON.stringify(document()), [DOWNLOAD]: agentScript('1.0.0') };
  fetches = [];
  active = new Set();
  runtimes = [];
  service = makeService();
  configureAcpRegistryService(service);
  const app = express();
  app.use(express.json());
  app.use('/api', setupAcpRegistryRoutes(service));
  await listen(app);
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  configureAcpRegistryService(null);
  clearAllSessions();
  __resetRuntimeManager();
  mock.restoreAll();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('MICHI_ENABLED_RUNTIMES', () => {
  test('unset allows registry agents; a set list must name acp-registry; cloud mode never', () => {
    assert.equal(registryAgentsAllowed({}), true);
    assert.equal(registryAgentsAllowed({ MICHI_ENABLED_RUNTIMES: 'kiro,claude' }), false);
    assert.equal(registryAgentsAllowed({ MICHI_ENABLED_RUNTIMES: 'kiro, acp-registry' }), true);
    assert.equal(registryAgentsAllowed({ MICHI_ENABLED_RUNTIMES: 'none' }), false);
    assert.equal(registryAgentsAllowed({ MICHI_CLOUD: '1' }), false);
    assert.equal(registryAgentsAllowed({ MICHI_CLOUD: '1', MICHI_ENABLED_RUNTIMES: 'acp-registry' }), false);
  });
});

describe('ACP Registry routes', () => {
  test('list: built-ins left out, each agent with its installability; the check runs at most once a day; refresh fetches', async () => {
    const listing = await list();
    assert.equal(listing.platform, 'linux-x86_64');
    assert.equal(typeof listing.fetchedAt, 'number');
    assert.deepEqual(listing.agents.map((agent) => [agent.id, agent.runtimeId, agent.installable, agent.notInstallableReason ?? agent.installKind]), [
      ['fake', 'acp-fake', true, 'binary'],
      ['no-checksum', 'acp-no-checksum', false, 'no_sha256'],
      ['other-platform', 'acp-other-platform', false, 'no_build_for_platform'],
      ['python', 'acp-python', false, 'uvx_unsupported'],
    ]);
    assert.equal(agentView(listing, 'fake')?.downloadHost, 'downloads.example.test');
    await list();
    assert.deepEqual(fetches, [ACP_REGISTRY_URL], 'a second open the same day reads the cache');
    await list('?refresh=1');
    assert.deepEqual(fetches, [ACP_REGISTRY_URL, ACP_REGISTRY_URL]);
  });

  test('install needs the confirmation, then runs in the background to installed and registers acp-<id>', async () => {
    await list();
    const refused = await json('POST', '/acp-registry/install', { id: 'fake' });
    assert.equal(refused.status, 409);
    const body = await refused.json() as Record<string, unknown>;
    assert.deepEqual({ code: body.code, reason: body.reason, downloadHost: body.downloadHost, installKind: body.installKind },
      { code: 'confirmation_required', reason: 'first_install', downloadHost: 'downloads.example.test', installKind: 'binary' });
    assert.match(String(body.error), /sends your code and prompts to its own model provider/);
    assert.equal(fs.existsSync(path.join(dataDir, 'acp-agents', 'fake')), false, 'nothing installed without the confirmation');
    assert.deepEqual(fetches, [ACP_REGISTRY_URL], 'nothing downloaded');

    const job = await install();
    assert.equal(job.phase, 'installed');
    assert.equal(readReceipt(path.join(dataDir, 'acp-agents'), 'fake')?.confirmedHost, 'downloads.example.test');
    assert.equal(getRuntime('acp-fake')?.label, 'Fake Agent');
    const installed = agentView(await list(), 'fake')?.installed;
    assert.deepEqual(installed && { version: installed.version, kind: installed.kind, updateAvailable: installed.updateAvailable },
      { version: '1.0.0', kind: 'binary', updateAvailable: false });

    const status = await (await json('GET', '/acp-registry/agents/fake/status')).json();
    assert.deepEqual(status, {
      id: 'fake', runtimeId: 'acp-fake', name: 'Fake Agent', version: '1.0.0', kind: 'binary',
      authMethods: [{ id: 'login', name: 'Fake Login' }], state: 'ready', job,
    });
    assert.equal((await json('POST', '/acp-registry/install', { id: 'fake', confirm: true })).status, 409, 'already installed');
  });

  test('a failed install reports its reason and installs nothing', async () => {
    routes[ACP_REGISTRY_URL] = JSON.stringify(document('1.0.0', DOWNLOAD, agentScript('1.0.0'), 'b'.repeat(64)));
    await list();
    const job = await install();
    assert.equal(job.phase, 'failed');
    assert.equal(job.failure?.reason, 'sha256_mismatch');
    assert.equal(getRuntime('acp-fake'), undefined);
    assert.equal(readReceipt(path.join(dataDir, 'acp-agents'), 'fake'), null);
  });

  test('not-installable and unknown agents are refused', async () => {
    await list();
    const python = await json('POST', '/acp-registry/install', { id: 'python', confirm: true });
    assert.equal(python.status, 409);
    assert.deepEqual(await python.json(), { error: 'python cannot be installed here (uvx_unsupported)', code: 'not_installable', reason: 'uvx_unsupported' });
    assert.equal((await json('POST', '/acp-registry/install', { id: 'kiro', confirm: true })).status, 404, 'a built-in is never listed');
    assert.equal((await json('POST', '/acp-registry/install', { id: '../x', confirm: true })).status, 400);
  });

  test('update: flagged by the check, installed only on request, without asking again from the same host and kind', async () => {
    await list();
    await install();
    routes[ACP_REGISTRY_URL] = JSON.stringify(document('2.0.0'));
    routes[DOWNLOAD] = agentScript('2.0.0');
    assert.equal(agentView(await list(), 'fake')?.installed?.updateAvailable, false, 'the cached index is a day fresh');
    const flagged = agentView(await list('?refresh=1'), 'fake')?.installed;
    assert.deepEqual(flagged && [flagged.updateAvailable, flagged.latestVersion, flagged.reconfirm], [true, '2.0.0', undefined]);
    assert.equal(readReceipt(path.join(dataDir, 'acp-agents'), 'fake')?.version, '1.0.0', 'the check installs nothing');
    const response = await json('POST', '/acp-registry/update', { id: 'fake' });
    assert.equal(response.status, 202);
    await service.settled('fake');
    assert.equal(readReceipt(path.join(dataDir, 'acp-agents'), 'fake')?.version, '2.0.0');
    assert.equal((await json('POST', '/acp-registry/update', { id: 'fake' })).status, 409, 'up to date');
  });

  test('update from another download host needs the confirmation again', async () => {
    await list();
    await install();
    routes[ACP_REGISTRY_URL] = JSON.stringify(document('2.0.0', OTHER_HOST));
    routes[OTHER_HOST] = agentScript('2.0.0');
    assert.equal(agentView(await list('?refresh=1'), 'fake')?.installed?.reconfirm, 'host_changed');
    const refused = await json('POST', '/acp-registry/update', { id: 'fake' });
    assert.equal(refused.status, 409);
    assert.equal((await refused.json() as { reason: string }).reason, 'host_changed');
    assert.equal((await json('POST', '/acp-registry/update', { id: 'fake', confirm: true })).status, 202);
    await service.settled('fake');
    assert.equal(readReceipt(path.join(dataDir, 'acp-agents'), 'fake')?.confirmedHost, 'elsewhere.example.test');
  });

  test('an update leaves a running turn alone: its session is released once the turn ends, then the old instance stops', async () => {
    await list();
    await install();
    const [old] = runtimes;
    const busy = registerLiveSession('node-busy', { runtimeId: 'acp-fake' });
    registerLiveSession('node-idle', { runtimeId: 'acp-fake' });
    active.add('node-busy');
    routes[ACP_REGISTRY_URL] = JSON.stringify(document('2.0.0'));
    routes[DOWNLOAD] = agentScript('2.0.0');
    await list('?refresh=1');
    await json('POST', '/acp-registry/update', { id: 'fake' });
    await service.settled('fake');
    assert.equal(runtimes.length, 2);
    assert.equal((getRuntime('acp-fake') as unknown as { label: string }).label, 'Fake Agent');
    assert.equal(runtimes[1].receipt.version, '2.0.0', 'new sessions open on the new version');
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(old.calls, ['release node-idle'], 'the running turn keeps its session and process');
    assert.equal(peekLiveSession('node-busy'), busy);
    active.delete('node-busy');
    await service.retired();
    assert.deepEqual(old.calls, ['release node-idle', 'release node-busy', 'shutdown']);
    assert.equal(peekLiveSession('node-busy'), undefined, 'its next turn opens on the new instance');
    assert.deepEqual(runtimes[1].calls, []);
  });

  test('remove unregisters the runtime, stops its sessions and deletes its files', async () => {
    await list();
    await install();
    registerLiveSession('node-a', { runtimeId: 'acp-fake' });
    const response = await json('DELETE', '/acp-registry/agents/fake');
    assert.equal(response.status, 200);
    assert.equal(getRuntime('acp-fake'), undefined);
    assert.deepEqual(runtimes[0].calls, ['release node-a', 'shutdown']);
    assert.equal(fs.existsSync(path.join(dataDir, 'acp-agents', 'fake')), false);
    assert.equal((await json('DELETE', '/acp-registry/agents/fake')).status, 404);
    assert.equal(agentView(await list(), 'fake')?.installed, undefined);
  });

  test('registered again from the receipts at the next start, after the leftovers are swept', async () => {
    await list();
    await install();
    fs.mkdirSync(path.join(dataDir, 'acp-agents', '.staging', 'x'), { recursive: true });
    __resetRuntimeManager();
    const restarted = makeService();
    restarted.registerInstalled();
    assert.equal(getRuntime('acp-fake')?.id, 'acp-fake');
    assert.equal(fs.existsSync(path.join(dataDir, 'acp-agents', '.staging')), false);
  });

  test('refused from a foreign origin, and everywhere when registry agents are off', async () => {
    const foreign = await json('GET', '/acp-registry', undefined, { origin: 'https://evil.example' });
    assert.equal(foreign.status, 403);
    const off = makeService(false);
    off.registerInstalled();
    const app = express();
    app.use(express.json());
    app.use('/off', setupAcpRegistryRoutes(off));
    const other = app.listen(0, '127.0.0.1');
    await once(other, 'listening');
    try {
      const response = await fetch(`http://127.0.0.1:${(other.address() as AddressInfo).port}/off/acp-registry`);
      assert.equal(response.status, 404);
      assert.equal((await response.json() as { code: string }).code, 'acp_registry_disabled');
    } finally {
      other.closeAllConnections();
      await new Promise<void>((resolve) => other.close(() => resolve()));
    }
  });
});

describe('a removed agent\'s chat', () => {
  const originalDataDir = process.env.MICHI_DATA_DIR;
  beforeEach(() => {
    process.env.MICHI_DATA_DIR = dataDir;
    closeDb();
    initDb();
  });
  afterEach(() => {
    closeDb();
    if (originalDataDir === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = originalDataDir;
  });

  test('stays readable and fails to continue with a clear error until the agent is reinstalled', async () => {
    await list();
    await install();
    repository.saveWorkspace({ id: 'ws', name: 'Workspace', cwd: dataDir, owner_user_id: 'alice', created_at: 1, updated_at: 1 });
    getDb().prepare("INSERT INTO nodes (id,workspace_id,kind,status,created_at,runtime_id) VALUES ('node-a','ws','chat','idle',1,'acp-fake')").run();
    getDb().prepare("INSERT INTO messages (id,node_id,role,content,seq,created_at) VALUES ('m1','node-a','user','hello',0,1)").run();
    await json('DELETE', '/acp-registry/agents/fake');

    const manager = { resolvePrimaryAgentBinding: async () => null, getRuntime: () => undefined } as unknown as ChatManager;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { Object.assign(req, { user: { id: 'alice' } }); next(); });
    app.use('/api', setupMichiRoutes(manager));
    const chats = app.listen(0, '127.0.0.1');
    await once(chats, 'listening');
    try {
      const response = await fetch(`http://127.0.0.1:${(chats.address() as AddressInfo).port}/api/chats/node-a/load`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cwd: dataDir, nodeId: 'node-a', workspaceId: 'ws' }),
      });
      assert.equal(response.status, 409);
      assert.deepEqual(await response.json(), {
        code: 'runtime_not_installed',
        error: 'Fake Agent is not installed on this machine. Its messages stay readable; install it again from the ACP Registry to continue this chat.',
      });
      assert.deepEqual(repository.listMessages('node-a').map((message) => message.content), ['hello']);
    } finally {
      chats.closeAllConnections();
      await new Promise<void>((resolve) => chats.close(() => resolve()));
    }
    assert.equal(service.chatUnavailable('kiro'), null, 'only a registry runtime id');
  });
});
