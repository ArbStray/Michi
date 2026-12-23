// Cross-machine writes, P1 acceptance (docs/features/cross-machine-collaboration.md, 分期与验收 P1):
// two isolated backends stand in for the Mac and the devbox, as in crossMachineReads.integration.
// The devbox is a real backend process (its own data directory, remote access with a bearer
// token, loopback only). This test process is the Mac: its saved connection reaches the devbox
// through a loopback proxy that can drop one answer, which is how "the connection broke after
// the devbox acted, before the Mac heard back" happens here.
//
//  - A message to a devbox thread starts one turn there; its answer comes back to the asking
//    thread as one peer_reply wake, and the same event delivered again wakes nothing more.
//  - A new thread waits for the devbox user (GET /api/peer-approvals). Its answer is lost, the
//    user allows it, the connection comes back: the Mac asks by the request id and gets the
//    thread; the same request again returns that thread; the devbox holds one new thread with
//    one first turn; the asking thread's reply names the same reference.
//  - A declined thread reaches the asking thread as declined. An offline machine is said at
//    once and nothing is recorded to send later. Another machine's backend cannot answer the
//    devbox user's card.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import {
  applyTurnEvent, backendEntityId, createDurableTurn, userTurnAssistantId,
  type ChatStreamEvent, type DurableTurnSnapshot, type PeerApprovalDto, type PeerReplyEventV1,
} from 'michi-shared';
import { closeDb, getDb, initDb } from '../src/services/db';
import { beginTurn, finalizeTurn, saveNode } from '../src/services/dbRepository';
import { saveBackendConnection } from '../src/services/backendConnections';
import { configurePeerClient } from '../src/services/crossMachine/peerClient';
import { localMachineId } from '../src/services/crossMachine/machineIdentity';
import {
  peerOutboundRequest, peerReplyWakeId, pollPeerConnection, recordPeerReply, renderPeerReply,
} from '../src/services/crossMachine/crossMachineWrites';
import { sendToThreadTool, type ThreadMessageApprover } from '../src/agents/threadMessageTool';
import { getWake } from '../src/services/wakes/wakeStore';

const BACKEND_DIR = path.resolve(__dirname, '..');
const TOKEN = 'devbox-remote-token-0123456789';
const ev = (event: ChatStreamEvent['event'], data: Record<string, unknown>) => ({ event, data }) as ChatStreamEvent;
const noApproval: ThreadMessageApprover = async () => { throw new Error('no local approval expected'); };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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

function workspace(id: string, name: string): void {
  getDb().prepare('INSERT INTO workspaces (id, name, settings, created_at, updated_at) VALUES (?, ?, NULL, 1, 1)').run(id, name);
}

function thread(workspaceId: string, nodeId: string, title: string, sessionId: string | null = null): void {
  getDb().prepare('INSERT INTO trees (id, workspace_id, root_node_id, last_active_at, created_at) VALUES (?, ?, ?, 1, 1)')
    .run(`t-${nodeId}`, workspaceId, nodeId);
  saveNode({ id: nodeId, workspace_id: workspaceId, tree_id: `t-${nodeId}`, parent_node_id: null, kind: 'chat', title, status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
  if (sessionId) getDb().prepare('UPDATE nodes SET acp_session_id = ? WHERE id = ?').run(sessionId, nodeId);
}

/** A turn the user sent (hop 0), still running: the one that calls send_to_thread. */
function runningUserTurn(workspaceId: string, nodeId: string, turnId: string, text: string): void {
  const snapshot: DurableTurnSnapshot = createDurableTurn({
    turnId, assistantId: userTurnAssistantId(nodeId, turnId), nodeId, workspaceId, displayUserText: text, startedAt: Date.now(),
  });
  beginTurn(snapshot);
}

function completedTurn(workspaceId: string, nodeId: string, n: number, user: string, reply: string): void {
  const snapshot = createDurableTurn({ turnId: `turn-${nodeId}-${n}`, assistantId: `a-${nodeId}-${n}`, nodeId, workspaceId, displayUserText: user, startedAt: 10 * n });
  beginTurn(snapshot);
  const answer = applyTurnEvent(snapshot, ev('chunk', { seq: snapshot.lastAppliedSeq + 1, text: reply }));
  finalizeTurn(applyTurnEvent(answer, ev('done', { seq: answer.lastAppliedSeq + 1, stopReason: 'end_turn', completedAt: 10 * n + 5 })));
}

async function waitForHealth(url: string, child: ChildProcess, stderr: () => string): Promise<void> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`devbox backend exited ${child.exitCode}: ${stderr()}`);
    try {
      const response = await fetch(`${url}/api/health`, { headers: { Authorization: `Bearer ${TOKEN}` } });
      if (response.ok) return;
    } catch { /* not listening yet */ }
    await sleep(250);
  }
  throw new Error(`devbox backend did not answer: ${stderr()}`);
}

/** The Mac's way to the devbox. `drop`: the next write reaches the devbox, and its answer never comes back. */
function startProxy(targetPort: number): Promise<{ server: http.Server; port: number; mode: { drop: 'write' | null } }> {
  const mode: { drop: 'write' | null } = { drop: null };
  const server = http.createServer((req, res) => {
    const dropThis = mode.drop === 'write' && req.url?.endsWith('/peer/v1/write');
    if (dropThis) mode.drop = null;
    const upstream = http.request({ host: '127.0.0.1', port: targetPort, path: req.url, method: req.method, headers: req.headers }, (answer) => {
      if (dropThis) {
        // The devbox acted and answered; the connection breaks before the Mac reads it.
        answer.resume();
        answer.on('end', () => req.socket.destroy());
        return;
      }
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    upstream.on('error', () => { res.destroy(); });
    req.pipe(upstream);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as net.AddressInfo).port, mode })));
}

describe('cross-machine writes between two backends (P1)', { timeout: 300_000 }, () => {
  const saved = { dataDir: process.env.MICHI_DATA_DIR, configDir: process.env.MICHI_CONFIG_DIR };
  let root: string;
  let devboxData: string;
  let devbox: ChildProcess;
  let devboxStderr = '';
  let devboxUrl: string;
  let proxy: Awaited<ReturnType<typeof startProxy>>;
  let devboxId: string;
  let offlineId: string;
  let devboxMachineId: string;
  const ref = (id: string) => backendEntityId(devboxId, id);
  const caller = { ownerUserId: null, workspaceId: 'ws-mac', nodeId: 'n-mac-src', isAgentRun: false };
  const devboxFetch = (route: string, init: RequestInit = {}) => fetch(`${devboxUrl}/api${route}`, {
    ...init, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  /** The devbox's own database, read beside its backend. */
  const devboxDb = <T>(read: (db: DatabaseSync) => T): T => {
    const db = new DatabaseSync(path.join(devboxData, 'data.db'), { readOnly: true });
    try { return read(db); } finally { db.close(); }
  };
  /** Polls the devbox until `done` says the poll owed what it waited for. */
  async function pollUntil(done: (owed: string[]) => boolean, ms = 90_000): Promise<string[]> {
    const deadline = Date.now() + ms;
    const all: string[] = [];
    while (Date.now() < deadline) {
      all.push(...await pollPeerConnection(devboxId));
      if (done(all)) return all;
      await sleep(500);
    }
    const turns = devboxDb((db) => db.prepare('SELECT node_id, turn_id, status, error FROM turns ORDER BY started_at DESC LIMIT 4').all());
    throw new Error(`no reply within ${ms}ms; devbox turns ${JSON.stringify(turns)}; devbox: ${devboxStderr.slice(-1500)}`);
  }
  /** The devbox user stops a turn: its answer ends at once (whatever the runtime would still do). */
  async function stopOnDevbox(nodeId: string, turnId: string): Promise<void> {
    await devboxFetch(`/chats/${encodeURIComponent(nodeId)}/cancel`, { method: 'POST', body: JSON.stringify({ turnId }) });
  }
  async function approvals(): Promise<PeerApprovalDto[]> {
    return ((await (await devboxFetch('/peer-approvals')).json()) as { approvals: PeerApprovalDto[] }).approvals;
  }

  before(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-cross-machine-p1-'));
    devboxData = path.join(root, 'devbox');
    const macData = path.join(root, 'mac');

    process.env.MICHI_DATA_DIR = devboxData;
    closeDb();
    initDb();
    workspace('ws-dev', 'michi-dev');
    thread('ws-dev', 'n-dev-soak', 'Soak test r3', 'sess-dev-soak');
    completedTurn('ws-dev', 'n-dev-soak', 1, 'start the soak test', 'Soak test r3 is running.');
    workspace('ws-dev-archived', 'Old');
    getDb().prepare('UPDATE workspaces SET archived_at = 1 WHERE id = ?').run('ws-dev-archived');
    devboxMachineId = localMachineId();
    fs.writeFileSync(path.join(devboxData, 'config.json'), JSON.stringify({ crossMachine: { requireApproval: true } }));
    closeDb();

    const port = await freePort();
    devboxUrl = `http://127.0.0.1:${port}`;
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
      MICHI_AGENT_RUNTIME: 'pi',
      MICHI_SCHEDULED_JOBS: '0',
      TS_NODE_TRANSPILE_ONLY: '1',
    };
    delete env.MICHI_REQUIRE_AUTH;
    delete env.MICHI_CLOUD;
    devbox = spawn(process.execPath, ['--experimental-sqlite', '--require', 'ts-node/register', 'src/server.ts'], {
      cwd: BACKEND_DIR, env, stdio: ['ignore', 'ignore', 'pipe'],
    });
    devbox.stderr?.on('data', (chunk) => { devboxStderr = (devboxStderr + String(chunk)).slice(-6000); });
    await waitForHealth(devboxUrl, devbox, () => devboxStderr);
    proxy = await startProxy(port);
    const offlinePort = await freePort();

    process.env.MICHI_DATA_DIR = macData;
    process.env.MICHI_CONFIG_DIR = macData;
    closeDb();
    initDb();
    workspace('ws-mac', 'Michi');
    thread('ws-mac', 'n-mac-src', 'Release prep');
    runningUserTurn('ws-mac', 'n-mac-src', 'turn-mac-1', 'hand the soak test to the devbox');
    devboxId = saveBackendConnection({ name: 'devbox', apiUrl: `http://127.0.0.1:${proxy.port}`, token: TOKEN }).id;
    offlineId = saveBackendConnection({ name: 'mini', apiUrl: `http://127.0.0.1:${offlinePort}`, token: TOKEN }).id;
    configurePeerClient({ handshakeTimeoutMs: 5_000, readTimeoutMs: 15_000 });
  });

  after(async () => {
    configurePeerClient();
    closeDb();
    devbox?.kill('SIGTERM');
    await new Promise<void>((resolve) => { if (!devbox || devbox.exitCode !== null) resolve(); else devbox.once('exit', () => resolve()); });
    await new Promise<void>((resolve) => proxy?.server.close(() => resolve()) ?? resolve());
    if (saved.dataDir === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = saved.dataDir;
    if (saved.configDir === undefined) delete process.env.MICHI_CONFIG_DIR; else process.env.MICHI_CONFIG_DIR = saved.configDir;
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('a message to a devbox thread starts one turn there, and its answer wakes the asking thread once', async () => {
    const sent = await sendToThreadTool(caller, { nodeId: ref('n-dev-soak'), text: 'How far is the soak test?', wake: true }, noApproval, null);
    const result = JSON.parse(sent.content[0].text);
    assert.equal(sent.isError, undefined, sent.content[0].text);
    assert.equal(result.status, 'started', sent.content[0].text);
    assert.equal(result.machine, 'devbox');
    assert.equal(result.target.nodeId, ref('n-dev-soak'));
    assert.equal(result.target.title, 'Soak test r3');
    const requestId: string = result.requestId;

    const turns = devboxDb((db) => db.prepare('SELECT turn_id FROM turns WHERE node_id = ? ORDER BY started_at').all('n-dev-soak') as Array<{ turn_id: string }>);
    assert.deepEqual(turns.map((row) => row.turn_id), ['turn-n-dev-soak-1', result.turnId], 'one new turn, with the id the answer named');
    const message = devboxDb((db) => db.prepare("SELECT content, metadata FROM messages WHERE node_id = ? AND role = 'user' ORDER BY seq DESC LIMIT 1").get('n-dev-soak') as { content: string; metadata: string });
    assert.match(message.content, /^\[Thread message\] From "Release prep" on .+, another machine\./);
    assert.equal(JSON.parse(message.metadata).threadMessage.hop, 1);

    await stopOnDevbox('n-dev-soak', result.turnId);
    // Read the queue before the Mac does, as a second delivery of the same event would bring it.
    let early: PeerReplyEventV1 | undefined;
    for (let i = 0; i < 120 && !early; i += 1) {
      const pulled = await devboxFetch('/peer/v1/replies', { method: 'POST', body: JSON.stringify({ machineId: devboxMachineId, callerConnectionId: devboxId, fromMachineId: localMachineId(), after: 0 }) });
      early = ((await pulled.json()) as { events: PeerReplyEventV1[] }).events.find((event) => event.requestId === requestId);
      if (!early) await sleep(500);
    }
    assert.ok(early, `the devbox queued the answer: ${devboxStderr.slice(-1500)}`);

    const owed = await pollUntil((wakes) => wakes.includes(peerReplyWakeId(requestId)));
    assert.deepEqual(owed.filter((id) => id === peerReplyWakeId(requestId)), [peerReplyWakeId(requestId)]);
    assert.equal(recordPeerReply(devboxMachineId, early!), null, 'the same event again wakes nothing');
    assert.deepEqual(await pollPeerConnection(devboxId), [], 'the confirmed event is not delivered again');
    assert.equal((getDb().prepare("SELECT COUNT(*) AS n FROM wakes WHERE source_kind = 'peer_reply' AND source_ref = ?").get(requestId) as { n: number }).n, 1);

    const wake = getWake(peerReplyWakeId(requestId))!;
    assert.equal(wake.targetNodeId, 'n-mac-src');
    assert.equal(wake.callerTurnId, 'turn-mac-1');
    const rendered = renderPeerReply(wake);
    assert.ok('text' in rendered, JSON.stringify(rendered));
    assert.match(rendered.text, /^\[Thread reply\] From "Soak test r3" \(nodeId remote:[^)]+\) on devbox, another machine/);
    assert.deepEqual(rendered.userMetadata?.threadMessage, { fromNodeId: ref('n-dev-soak'), fromTitle: 'Soak test r3', kind: 'reply', hop: 2, fromMachine: 'devbox' });
    assert.equal(peerOutboundRequest(requestId)?.state, 'replied');
  });

  test('a new thread whose answer is lost: allowed there, asked about by id, one thread with one first turn, the same reference back', async () => {
    proxy.mode.drop = 'write';
    const sent = await sendToThreadTool(caller, { workspaceId: ref('ws-dev'), title: 'Soak test r4', text: 'Run soak test r4 and report.' }, noApproval, null);
    const result = JSON.parse(sent.content[0].text);
    assert.equal(result.status, 'unknown', sent.content[0].text);
    assert.match(result.next, /do not send it again/);
    const requestId: string = result.requestId;
    assert.equal(peerOutboundRequest(requestId)?.state, 'unknown', 'the request id was saved before it went out');

    // The devbox got it: its user is asked, with the machine, the action, where it came from, the text, runtime and mode.
    const [card] = (await approvals()).filter((approval) => approval.id.endsWith(requestId));
    assert.ok(card, 'the devbox user is asked');
    assert.equal(card.fromTitle, 'Release prep');
    assert.equal(card.workspaceName, 'michi-dev');
    assert.equal(card.title, 'Soak test r4');
    assert.equal(card.text, 'Run soak test r4 and report.');
    assert.equal(card.runtimeLabel, 'Pi');
    assert.equal(card.permissionLabel, 'Ask');

    // Another machine's backend cannot answer it for the user.
    const asPeer = await devboxFetch(`/peer-approvals/${encodeURIComponent(card.id)}/decision`, { method: 'POST', headers: { 'x-michi-via': 'desktop-peer' }, body: JSON.stringify({ decision: 'allow' }) });
    assert.equal(asPeer.status, 403);
    const allowed = await devboxFetch(`/peer-approvals/${encodeURIComponent(card.id)}/decision`, { method: 'POST', body: JSON.stringify({ decision: 'allow' }) });
    assert.equal(allowed.status, 200, await allowed.clone().text());
    assert.equal(((await allowed.json()) as { state: string }).state, 'started', devboxStderr.slice(-1500));
    const again = await devboxFetch(`/peer-approvals/${encodeURIComponent(card.id)}/decision`, { method: 'POST', body: JSON.stringify({ decision: 'allow' }) });
    assert.equal(again.status, 409, 'a second answer does nothing');

    // Back online: the Mac asks by the request id and gets the thread.
    await pollPeerConnection(devboxId);
    const known = peerOutboundRequest(requestId)!;
    assert.ok(known.thread, JSON.stringify(known));
    assert.match(known.state, /^(started|replied)$/);
    const newNode = devboxDb((db) => db.prepare("SELECT id FROM nodes WHERE workspace_id = 'ws-dev' AND title = 'Soak test r4'").all() as Array<{ id: string }>);
    assert.equal(newNode.length, 1, 'one new thread');
    assert.equal(known.thread.nodeId, ref(newNode[0].id));

    // The same request again (a retry under its id) answers with that thread; another write under the id is refused.
    const outbound = getDb().prepare('SELECT request FROM peer_outbound_requests WHERE request_id = ?').get(requestId) as { request: string };
    const body = { ...JSON.parse(outbound.request), machineId: devboxMachineId, callerConnectionId: devboxId };
    const retried = await (await devboxFetch('/peer/v1/write', { method: 'POST', body: JSON.stringify(body) })).json() as { status: string; thread?: { nodeId: string } };
    assert.equal(retried.status, 'ok');
    assert.equal(retried.thread?.nodeId, known.thread.nodeId);
    const other = await (await devboxFetch('/peer/v1/write', { method: 'POST', body: JSON.stringify({ ...body, args: { ...body.args, text: 'something else' } }) })).json() as { status: string };
    assert.equal(other.status, 'conflict');
    const counts = devboxDb((db) => ({
      threads: (db.prepare("SELECT COUNT(*) AS n FROM nodes WHERE workspace_id = 'ws-dev' AND title = 'Soak test r4'").get() as { n: number }).n,
      turns: (db.prepare('SELECT COUNT(*) AS n FROM turns WHERE node_id = ?').get(newNode[0].id) as { n: number }).n,
    }));
    assert.deepEqual(counts, { threads: 1, turns: 1 }, 'one new thread with one first turn');

    // Its answer comes back to the asking thread under the same reference.
    await stopOnDevbox(newNode[0].id, known.thread.turnId);
    await pollUntil((wakes) => wakes.includes(peerReplyWakeId(requestId)));
    const rendered = renderPeerReply(getWake(peerReplyWakeId(requestId))!);
    assert.ok('text' in rendered);
    assert.equal(rendered.userMetadata?.threadMessage?.fromNodeId, known.thread.nodeId);
    assert.equal(rendered.userMetadata?.threadMessage?.fromTitle, 'Soak test r4');
  });

  test('a declined thread reaches the asking thread as declined, and nothing starts there', async () => {
    const sent = await sendToThreadTool(caller, { workspaceId: ref('ws-dev'), title: 'Wipe the cache', text: 'Wipe the build cache.' }, noApproval, null);
    const result = JSON.parse(sent.content[0].text);
    assert.equal(result.status, 'awaiting_approval', sent.content[0].text);
    const [card] = (await approvals()).filter((approval) => approval.id.endsWith(result.requestId));
    const denied = await devboxFetch(`/peer-approvals/${encodeURIComponent(card.id)}/decision`, { method: 'POST', body: JSON.stringify({ decision: 'deny' }) });
    assert.equal(((await denied.json()) as { state: string }).state, 'declined');
    await pollUntil((wakes) => wakes.includes(peerReplyWakeId(result.requestId)));
    assert.equal(peerOutboundRequest(result.requestId)?.state, 'declined');
    const rendered = renderPeerReply(getWake(peerReplyWakeId(result.requestId))!);
    assert.ok('text' in rendered);
    assert.match(rendered.text, /The user on devbox declined it, so no thread was started there\./);
    assert.equal(rendered.userMetadata?.threadMessage?.declined, true);
    assert.equal(devboxDb((db) => (db.prepare("SELECT COUNT(*) AS n FROM nodes WHERE title = 'Wipe the cache'").get() as { n: number }).n), 0);
  });

  test('an offline machine is said at once, and nothing is kept to send later; an archived workspace takes no thread', async () => {
    const before = (getDb().prepare('SELECT COUNT(*) AS n FROM peer_outbound_requests').get() as { n: number }).n;
    const offline = await sendToThreadTool(caller, { nodeId: backendEntityId(offlineId, 'n-x'), text: 'hello', wake: true }, noApproval, null);
    assert.equal(offline.isError, true);
    assert.match(offline.content[0].text, /TARGET_OFFLINE/);
    assert.match(offline.content[0].text, /mini is offline .*nothing was sent, and nothing will be sent when it is back/);
    assert.equal((getDb().prepare('SELECT COUNT(*) AS n FROM peer_outbound_requests').get() as { n: number }).n, before);
    const archived = await sendToThreadTool(caller, { workspaceId: ref('ws-dev-archived'), text: 'hello' }, noApproval, null);
    assert.equal(JSON.parse(archived.content[0].text).status, 'refused', archived.content[0].text);
    const waiting = await sendToThreadTool(caller, { nodeId: ref('n-dev-soak'), text: 'hello', wait: true }, noApproval, null);
    assert.match(waiting.content[0].text, /wait is not available for a thread on another machine/);
  });
});
