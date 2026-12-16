// Cross-machine reads, P0 acceptance (docs/features/cross-machine-collaboration.md, 分期与验收 P0):
// two isolated backends stand in for the Mac and the devbox. The devbox is a real backend
// process (its own data directory, remote access with a bearer token, loopback only); this
// test process is the Mac, holding a saved direct connection to it, plus one to an older
// Michi (answers /api/health, has no peer routes) and one to a closed port (offline).
//
//  - Both machines hold a thread with the same title. The assistant (⌘J), given the On
//    screen reference of the devbox thread, reads its last decision there.
//  - An ordinary chat searches across machines, and from a devbox result reads on, pages
//    and reads the overview and the chat pane, all on the devbox.
//  - Naming the offline or the older machine says which; the search across machines names
//    both as not searched; a target that is not there is "not found".
//  - The devbox's temporary chat and its workspace without AI navigation never appear in
//    results, and cannot be read by id.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import express from 'express';
import { applyTurnEvent, backendEntityId, createDurableTurn, type ChatStreamEvent, type DurableTurnSnapshot } from 'michi-shared';
import { closeDb, getDb, initDb } from '../src/services/db';
import { beginTurn, finalizeTurn, saveNode } from '../src/services/dbRepository';
import { getBackendConnection, saveBackendConnection } from '../src/services/backendConnections';
import { assistantTool, runAssistantTool, type AssistantToolContext } from '../src/assistant/tools';
import {
  inspectPaneAnywhere, listThreadsAnywhere, readNodeAnywhere, readNodeOverviewAnywhere, readPaneOutputAnywhere, searchMessagesAnywhere,
} from '../src/services/crossMachine/crossMachineReads';
import { configurePeerClient, reachMachine } from '../src/services/crossMachine/peerClient';
import { localMachineId } from '../src/services/crossMachine/machineIdentity';

const BACKEND_DIR = path.resolve(__dirname, '..');
const TOKEN = 'devbox-remote-token-0123456789';
const ev = (event: ChatStreamEvent['event'], data: Record<string, unknown>) => ({ event, data }) as ChatStreamEvent;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** A completed turn: the user's text, then the reply. */
function turn(workspaceId: string, nodeId: string, n: number, user: string, reply: string): void {
  const snapshot: DurableTurnSnapshot = createDurableTurn({
    turnId: `turn-${nodeId}-${n}`, assistantId: `a-${nodeId}-${n}`, nodeId, workspaceId, displayUserText: user, startedAt: 10 * n,
  });
  beginTurn(snapshot);
  const answer = applyTurnEvent(snapshot, ev('chunk', { seq: snapshot.lastAppliedSeq + 1, text: reply }));
  finalizeTurn(applyTurnEvent(answer, ev('done', { seq: answer.lastAppliedSeq + 1, stopReason: 'end_turn', completedAt: 10 * n + 5 })));
}

function workspace(id: string, name: string, settings: Record<string, unknown> | null = null): void {
  getDb().prepare('INSERT INTO workspaces (id, name, settings, created_at, updated_at) VALUES (?, ?, ?, 1, 1)')
    .run(id, name, settings ? JSON.stringify(settings) : null);
}

function thread(workspaceId: string, nodeId: string, title: string, overview?: string): void {
  getDb().prepare('INSERT INTO trees (id, workspace_id, root_node_id, last_active_at, created_at) VALUES (?, ?, ?, 1, 1)')
    .run(`t-${nodeId}`, workspaceId, nodeId);
  saveNode({ id: nodeId, workspace_id: workspaceId, tree_id: `t-${nodeId}`, parent_node_id: null, kind: 'chat', title, status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
  if (overview) getDb().prepare('UPDATE nodes SET branch_overview = ? WHERE id = ?').run(JSON.stringify([{ at: 1_700_000_000_000, text: overview }]), nodeId);
}

async function waitForHealth(url: string, child: ChildProcess, stderr: () => string): Promise<void> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`devbox backend exited ${child.exitCode}: ${stderr()}`);
    try {
      const response = await fetch(`${url}/api/health`, { headers: { Authorization: `Bearer ${TOKEN}` } });
      if (response.ok) return;
    } catch { /* not listening yet */ }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`devbox backend did not answer: ${stderr()}`);
}

describe('cross-machine reads between two backends (P0)', { timeout: 180_000 }, () => {
  const saved = { dataDir: process.env.MICHI_DATA_DIR, configDir: process.env.MICHI_CONFIG_DIR };
  let root: string;
  let devbox: ChildProcess;
  let devboxStderr = '';
  let oldServer: http.Server;
  let devboxId: string;
  let oldId: string;
  let offlineId: string;
  let devboxMachineId: string;
  const ref = (id: string) => backendEntityId(devboxId, id);

  before(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-cross-machine-'));
    const devboxData = path.join(root, 'devbox');
    const macData = path.join(root, 'mac');

    // The devbox's data, written before its backend opens it.
    process.env.MICHI_DATA_DIR = devboxData;
    closeDb();
    initDb();
    workspace('ws-dev', 'Michi');
    thread('ws-dev', 'n-dev-plan', 'Release plan', 'Decided to ship the pelican build on Friday.');
    turn('ws-dev', 'n-dev-plan', 1, 'pelican: which build do we ship?', 'Options: the heron build or the pelican build.');
    turn('ws-dev', 'n-dev-plan', 2, 'pelican: decide now', 'Decision: ship the pelican build on Friday.');
    thread('ws-dev', 'n-dev-temp', 'Scratch');
    getDb().prepare("UPDATE nodes SET memory_mode = 'off' WHERE id = 'n-dev-temp'").run();
    turn('ws-dev', 'n-dev-temp', 1, 'pelican secret in a temporary chat', 'pelican temporary answer');
    workspace('ws-dev-private', 'Private', { aiGlobalContext: false });
    thread('ws-dev-private', 'n-dev-private', 'Private plan');
    turn('ws-dev-private', 'n-dev-private', 1, 'pelican private notes', 'pelican private answer');
    devboxMachineId = localMachineId();
    closeDb();

    const port = await freePort();
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PORT: String(port),
      MICHI_BIND_HOST: '127.0.0.1',
      MICHI_REMOTE_ACCESS: '1',
      MICHI_REMOTE_TOKEN: TOKEN,
      MICHI_DATA_DIR: devboxData,
      MICHI_CONFIG_DIR: devboxData,
      MICHI_LOG_DIR: path.join(root, 'devbox-logs'),
      MICHI_ENABLED_RUNTIMES: 'pi',
      MICHI_SCHEDULED_JOBS: '0',
      TS_NODE_TRANSPILE_ONLY: '1',
    };
    delete env.MICHI_REQUIRE_AUTH;
    delete env.MICHI_CLOUD;
    devbox = spawn(process.execPath, ['--experimental-sqlite', '--require', 'ts-node/register', 'src/server.ts'], {
      cwd: BACKEND_DIR, env, stdio: ['ignore', 'ignore', 'pipe'],
    });
    devbox.stderr?.on('data', (chunk) => { devboxStderr = (devboxStderr + String(chunk)).slice(-4000); });
    await waitForHealth(`http://127.0.0.1:${port}`, devbox, () => devboxStderr);

    // An older Michi: a backend that answers, without the peer routes.
    const old = express();
    old.get('/api/health', (_req, res) => res.json({ status: 'healthy', service: 'michi-backend', connectionProtocol: 1 }));
    oldServer = http.createServer(old);
    await new Promise<void>((resolve) => oldServer.listen(0, '127.0.0.1', resolve));
    const oldPort = (oldServer.address() as net.AddressInfo).port;
    const offlinePort = await freePort();

    // The Mac: its own data, a thread with the same title, and the saved connections.
    process.env.MICHI_DATA_DIR = macData;
    process.env.MICHI_CONFIG_DIR = macData;
    closeDb();
    initDb();
    workspace('ws-mac', 'Michi');
    thread('ws-mac', 'n-mac-plan', 'Release plan');
    turn('ws-mac', 'n-mac-plan', 1, 'pelican on the Mac', 'Mac side: no decision yet.');
    devboxId = saveBackendConnection({ name: 'devbox', apiUrl: `http://127.0.0.1:${port}`, token: TOKEN }).id;
    oldId = saveBackendConnection({ name: 'old-box', apiUrl: `http://127.0.0.1:${oldPort}`, token: TOKEN }).id;
    offlineId = saveBackendConnection({ name: 'mini', apiUrl: `http://127.0.0.1:${offlinePort}`, token: TOKEN }).id;
    configurePeerClient({ handshakeTimeoutMs: 5_000, readTimeoutMs: 10_000 });
  });

  after(async () => {
    configurePeerClient();
    closeDb();
    devbox?.kill('SIGTERM');
    await new Promise<void>((resolve) => { if (!devbox || devbox.exitCode !== null) resolve(); else devbox.once('exit', () => resolve()); });
    await new Promise<void>((resolve) => oldServer?.close(() => resolve()) ?? resolve());
    if (saved.dataDir === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = saved.dataDir;
    if (saved.configDir === undefined) delete process.env.MICHI_CONFIG_DIR; else process.env.MICHI_CONFIG_DIR = saved.configDir;
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('the handshake tells ready, an older version and an unreachable machine apart, and records the machine', async () => {
    const ready = await reachMachine(devboxId);
    assert.equal(ready.status, 'ready');
    assert.equal(ready.status === 'ready' && ready.machineId, devboxMachineId);
    assert.equal(getBackendConnection(devboxId)?.machineId, devboxMachineId, 'the connection now names the machine it reached');
    assert.equal((await reachMachine(oldId)).status, 'unsupported');
    assert.equal((await reachMachine(offlineId)).status, 'unreachable');
  });

  test('⌘J: the assistant reads the On screen devbox thread\'s last decision, and says where it read it', async () => {
    const ctx: AssistantToolContext = { ownerUserId: null, workspaceId: null, nodeId: null, approveThreadMessage: (async () => { throw new Error('unused'); }) as never };
    // The reference the renderer's On screen line carries, as a michi:// link (assistantContext.ts).
    const onScreen = `michi://node/${encodeURIComponent(ref('n-dev-plan'))}`;
    const read = await runAssistantTool(assistantTool('read_node')!, ctx, { nodeId: onScreen });
    const body = read.content[0].text;
    assert.equal(read.isError, undefined, body);
    assert.match(body, /Read on devbox, another machine/);
    assert.match(body, /Decision: ship the pelican build on Friday\./);
    assert.doesNotMatch(body, /Mac side/, 'the same-titled thread here is not what was read');
    assert.ok(body.includes(`(${ref('n-dev-plan')})`), 'the header names the thread by the reference that reads it again');
    const overview = await runAssistantTool(assistantTool('read_node_overview')!, ctx, { nodeId: ref('n-dev-plan') });
    assert.match(overview.content[0].text, /Decided to ship the pelican build on Friday\./);
  });

  test('an ordinary chat searches across machines and reads on from a devbox result: pages, overview, chat pane', async () => {
    const search = await searchMessagesAnywhere('ws-mac', null, 'pelican', 'current', 10, { machine: 'all' });
    assert.equal('isError' in search && search.isError, false, search.text);
    assert.match(search.text, /\[this machine\] Michi · \[Release plan\]\(michi:\/\/node\/n-mac-plan\)/);
    assert.ok(search.text.includes(`[devbox] Michi · [Release plan]`), search.text);
    assert.ok(search.text.includes(`node: ${ref('n-dev-plan')}`), 'a devbox result carries a reusable reference');
    assert.ok(search.text.includes(`workspace: ${ref('ws-dev')}`));
    assert.match(search.text, /Not searched: .*old-box \(Michi version too old to be read\)/);
    assert.match(search.text, /mini \(unreachable: /);

    // The id from the result, as it is: the newest message, then on with the offset it names.
    const nodeRef = /node: (remote:[^,]+),/.exec(search.text.split('\n').find((line) => line.includes('[devbox]'))!)![1];
    assert.equal(nodeRef, ref('n-dev-plan'));
    const newest = await readNodeAnywhere('ws-mac', null, nodeRef, { limit: 1 }, 'n-mac-plan');
    assert.match(newest.text, /Decision: ship the pelican build on Friday\./);
    assert.match(newest.text, /continue with offset 2/);
    const older = await readNodeAnywhere('ws-mac', null, nodeRef, { offset: 2, limit: 1 }, 'n-mac-plan');
    assert.match(older.text, /pelican: decide now/);
    const first = await readNodeAnywhere('ws-mac', null, nodeRef, { from: 'head', limit: 1 }, 'n-mac-plan');
    assert.match(first.text, /pelican: which build do we ship\?/);
    const overview = await readNodeOverviewAnywhere('ws-mac', null, nodeRef, 'n-mac-plan');
    assert.match(overview.text, /Decided to ship the pelican build on Friday\./);

    const binding = { ownerUserId: null, workspaceId: 'ws-mac', backendConnectionId: 'local', callerNodeId: 'n-mac-plan' };
    const pane = await inspectPaneAnywhere(binding, { nodeId: nodeRef });
    assert.equal(pane.isError, undefined, pane.content[0].text);
    assert.ok(pane.content[0].text.includes(`paneId: node:${nodeRef}`), pane.content[0].text);
    assert.match(pane.content[0].text, /title: Release plan/);
    const output = await readPaneOutputAnywhere(binding, { paneId: `node:${nodeRef}`, selection: 'last_completed' });
    assert.equal(output.isError, undefined, output.content[0].text);
    assert.match(output.content[0].text, /Decision: ship the pelican build on Friday\./);
    assert.ok(output.content[0].text.includes(`on node ${nodeRef}`), 'the execution names the pane by its reference');

    const listed = await listThreadsAnywhere('ws-mac', null, ref('ws-dev'));
    assert.ok(listed.text.includes(`"id": "${ref('n-dev-plan')}"`), listed.text);
  });

  test('naming the offline or the older machine says which; a target that is not there is not found', async () => {
    const offline = await searchMessagesAnywhere('ws-mac', null, 'pelican', 'current', 10, { machine: 'mini' });
    assert.equal('isError' in offline && offline.isError, true);
    assert.match(offline.text, /^mini is unreachable, so it was not read: /);
    const older = await readNodeAnywhere('ws-mac', null, backendEntityId(oldId, 'n-x'));
    assert.match(older.text, /^old-box was not read: its Michi version cannot be read from another machine/);
    const missing = await readNodeAnywhere('ws-mac', null, ref('n-not-there'));
    assert.equal('isError' in missing && missing.isError, true);
    assert.match(missing.text, new RegExp(`node not found: ${ref('n-not-there')} \\(on devbox\\)`));
    const none = await searchMessagesAnywhere('ws-mac', null, 'zzyzx', 'current', 10, { machine: 'devbox' });
    assert.equal(none.text, 'No matches for "zzyzx" on 1 machine.');
    const unknown = await readNodeAnywhere('ws-mac', null, backendEntityId('remote-gone', 'n-x'));
    assert.match(unknown.text, /No connected machine is named "remote-gone"/);
  });

  test('the devbox\'s temporary chat and its workspace without AI navigation are never found, listed or read', async () => {
    const search = await searchMessagesAnywhere('ws-mac', null, 'pelican', 'current', 50, { machine: 'devbox' });
    assert.doesNotMatch(search.text, /Scratch|temporary|n-dev-temp|Private|n-dev-private|ws-dev-private/, search.text);
    const ctx: AssistantToolContext = { ownerUserId: null, workspaceId: null, nodeId: null, approveThreadMessage: (async () => { throw new Error('unused'); }) as never };
    const assistantSearch = await runAssistantTool(assistantTool('search_messages')!, ctx, { query: 'pelican', machine: 'all', limit: 50 });
    assert.doesNotMatch(assistantSearch.content[0].text, /Scratch|temporary|n-dev-temp|Private|n-dev-private/);
    const workspaces = await runAssistantTool(assistantTool('list_workspaces')!, ctx, { machine: 'devbox' });
    const listed = JSON.parse(workspaces.content[0].text);
    assert.deepEqual(listed.machines.map((m: { workspaces: Array<{ name: string }> }) => m.workspaces.map((ws) => ws.name)), [['Michi']]);
    const threads = await listThreadsAnywhere('ws-mac', null, ref('ws-dev'));
    assert.doesNotMatch(threads.text, /Scratch|n-dev-temp/);
    for (const nodeId of ['n-dev-temp', 'n-dev-private']) {
      const read = await readNodeAnywhere('ws-mac', null, ref(nodeId));
      assert.doesNotMatch(read.text, /pelican/, `${nodeId} reads nothing`);
      const pane = await readPaneOutputAnywhere({ ownerUserId: null, workspaceId: 'ws-mac', backendConnectionId: 'local' }, { nodeId: ref(nodeId) });
      assert.doesNotMatch(pane.content[0].text, /pelican/, `${nodeId}'s pane reads nothing`);
    }
    assert.match((await readNodeAnywhere('ws-mac', null, ref('n-dev-temp'))).text, /node not found/);
    assert.match((await listThreadsAnywhere('ws-mac', null, ref('ws-dev-private'))).text, /"Let AI navigate this workspace" is off/);
  });

  test('the devbox answers no phone, and no request meant for another machine', async () => {
    const connection = getBackendConnection(devboxId)!;
    const capabilities = await fetch(`${connection.apiUrl}/peer/v1/capabilities`, { headers: { Authorization: `Bearer ${TOKEN}`, 'x-michi-via': 'phone' } });
    assert.equal(capabilities.status, 403);
    const anonymous = await fetch(`${connection.apiUrl}/peer/v1/capabilities`);
    assert.equal(anonymous.status, 401, 'the bearer token still guards it');
    const mismatched = await fetch(`${connection.apiUrl}/peer/v1/read`, {
      method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'read_node', machineId: 'another-machine', callerConnectionId: devboxId, args: { nodeId: 'n-dev-plan' } }),
    });
    assert.equal(mismatched.status, 409);
  });

  test('a connection that now reaches another machine stops routing', async () => {
    const record = getBackendConnection(devboxId)!;
    const config = JSON.parse(fs.readFileSync(path.join(process.env.MICHI_DATA_DIR!, 'config.json'), 'utf8'));
    for (const row of config.backendConnections) if (row.id === devboxId) row.machineId = '00000000-0000-4000-8000-000000000000';
    fs.writeFileSync(path.join(process.env.MICHI_DATA_DIR!, 'config.json'), JSON.stringify(config), { mode: 0o600 });
    configurePeerClient({ handshakeTimeoutMs: 5_000, readTimeoutMs: 10_000 });
    const read = await readNodeAnywhere('ws-mac', null, ref('n-dev-plan'));
    assert.match(read.text, /^devbox was not read: the saved connection now reaches a different machine than before/);
    assert.doesNotMatch(read.text, /pelican/);
    assert.equal(record.machineId, devboxMachineId);
  });
});
