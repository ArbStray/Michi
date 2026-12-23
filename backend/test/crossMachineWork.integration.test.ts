import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { before, after, test } from 'node:test';
import { backendEntityId, createDurableTurn, userTurnAssistantId, type PeerApprovalDto } from 'michi-shared';
import { initDb, closeDb, getDb } from '../src/services/db';
import { beginTurn } from '../src/services/dbRepository';
import { saveBackendConnection } from '../src/services/backendConnections';
import { configurePeerClient } from '../src/services/crossMachine/peerClient';
import { startRunElsewhere, createJobElsewhere, pollPeerConnection, peerOutboundRequest, peerReplyWakeId, renderPeerReply } from '../src/services/crossMachine/crossMachineWrites';
import { inspectPaneAnywhere, readPaneOutputAnywhere } from '../src/services/crossMachine/crossMachineReads';
import { getWake } from '../src/services/wakes/wakeStore';

let root: string;
let child: ChildProcess;
let proxy: http.Server;
let targetUrl: string;
let connection: string;
let stderr = '';
const mode = { dropAfterApproval: false, lacksRun: false, legacyAccess: false };
let writeRequests = 0;
const savedDir = process.env.MICHI_DATA_DIR;
const caller = { ownerUserId: null, workspaceId: 'ws-caller', nodeId: 'n-caller', isAgentRun: false };
const ref = (id: string) => backendEntityId(connection, id);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const body = (result: { content: Array<{ text: string }> }) => JSON.parse(result.content[0].text);
async function remote(route: string, data?: unknown) {
  const response = await fetch(`${targetUrl}/api${route}`, data === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  assert.ok(response.ok, await response.clone().text());
  return response.json() as Promise<any>;
}
function targetDb<T>(read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path.join(root, 'target', 'data.db'), { readOnly: true });
  try { return read(db); } finally { db.close(); }
}
async function cardFor(requestId: string): Promise<PeerApprovalDto> {
  const card = (await remote('/peer-approvals')).approvals.find((card: PeerApprovalDto) => card.id.endsWith(requestId));
  assert.ok(card, requestId);
  return card;
}
async function decide(requestId: string, decision: 'allow' | 'deny') {
  return remote(`/peer-approvals/${encodeURIComponent((await cardFor(requestId)).id)}/decision`, { decision });
}
async function finish(runId: string) {
  for (let tries = 0; tries < 100; tries++) {
    const run = targetDb(db => db.prepare('SELECT status FROM agent_runs WHERE id = ?').get(runId));
    if (run?.status === 'running') break;
    await sleep(10);
  }
  await remote('/test/finish', { runId });
  for (let tries = 0; tries < 100; tries++) {
    if (targetDb(db => db.prepare('SELECT status FROM agent_runs WHERE id = ?').get(runId))?.status === 'completed') return;
    await sleep(10);
  }
  assert.fail('Run did not complete');
}

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-peer-work-'));
  const targetDir = path.join(root, 'target');
  child = fork(path.join(__dirname, 'helpers/peerWorkBackend.ts'), [], {
    execArgv: ['--require', 'ts-node/register/transpile-only'],
    env: { ...process.env, MICHI_DATA_DIR: targetDir, MICHI_CONFIG_DIR: targetDir, MICHI_DEFAULT_RUNTIME: 'test' },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  child.stderr?.on('data', chunk => { stderr += String(chunk); });
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Target did not start: ${stderr}`)), 25_000);
    child.once('message', message => { clearTimeout(timer); resolve((message as { port: number }).port); });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`Target exited ${code}: ${stderr}`)); });
  });
  targetUrl = `http://127.0.0.1:${port}`;
  proxy = http.createServer((req, res) => {
    if (req.url?.endsWith('/peer/v1/write')) writeRequests++;
    const drop = mode.dropAfterApproval && req.url?.endsWith('/peer/v1/write');
    if (drop) mode.dropAfterApproval = false;
    const upstream = http.request(`${targetUrl}${req.url}`, { method: req.method, headers: req.headers }, response => {
      if (drop || ((mode.lacksRun || mode.legacyAccess) && req.url?.endsWith('/capabilities'))) {
        let text = '';
        response.on('data', chunk => { text += String(chunk); });
        response.on('end', () => { void (async () => {
          const value = JSON.parse(text);
          if (drop) { await decide(value.requestId, 'allow'); req.socket.destroy(); }
          else {
            if (mode.lacksRun) value.operations = value.operations.filter((op: string) => op !== 'start_run');
            if (mode.legacyAccess) delete value.runAccessTiers;
            res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value));
          }
        })().catch(error => res.destroy(error)); });
      } else { res.writeHead(response.statusCode ?? 500, response.headers); response.pipe(res); }
    });
    upstream.on('error', error => res.destroy(error));
    req.pipe(upstream);
  });
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  process.env.MICHI_DATA_DIR = path.join(root, 'caller');
  closeDb(); initDb();
  getDb().exec(`INSERT INTO workspaces (id,name,created_at,updated_at) VALUES ('ws-caller','Caller',1,1);
    INSERT INTO trees (id,workspace_id,root_node_id,last_active_at,created_at) VALUES ('t-caller','ws-caller','n-caller',1,1);
    INSERT INTO nodes (id,workspace_id,tree_id,kind,title,status,minimized,created_at) VALUES ('n-caller','ws-caller','t-caller','chat','Research','idle',0,1);`);
  beginTurn(createDurableTurn({ nodeId: 'n-caller', workspaceId: 'ws-caller', turnId: 'turn-caller', assistantId: userTurnAssistantId('n-caller', 'turn-caller'), displayUserText: 'Delegate research', startedAt: Date.now() }));
  const address = proxy.address();
  assert.ok(address && typeof address !== 'string');
  connection = saveBackendConnection({ name: 'target', apiUrl: `http://127.0.0.1:${address.port}`, token: 'test-token-0123456789012345' }).id;
  configurePeerClient();
});
after(async () => {
  configurePeerClient(); closeDb();
  if (child && child.exitCode === null) { child.kill(); await new Promise(resolve => child.once('exit', resolve)); }
  if (proxy) { proxy.closeAllConnections(); await new Promise<void>(resolve => proxy.close(() => resolve())); }
  if (savedDir === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = savedDir;
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

test('the target can opt out of approval: Run and job start once and their results return', async () => {
  const settings = `${targetUrl}/api/cross-machine-settings`;
  const save = (requireApproval: unknown, headers = {}) => fetch(settings, {
    method: 'PATCH', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ requireApproval }),
  });
  assert.equal((await save(false, { 'x-michi-via': 'desktop-peer' })).status, 403);
  assert.equal((await save('false')).status, 400);
  assert.deepEqual(await (await fetch(settings)).json(), { requireApproval: true });
  assert.deepEqual(await (await save(false)).json(), { requireApproval: false });
  try {
    const result = body(await startRunElsewhere(caller, { workspaceId: ref('ws-target'), task: 'Research without a card', title: 'Direct Run', taskClass: 'research' }));
    assert.equal(result.status, 'started');
    assert.equal((await remote('/peer-approvals')).approvals.length, 0);
    const runId = result.run.runId.split(':').at(-1);
    await finish(runId);
    const job = body(await createJobElsewhere(caller, { workspaceId: ref('ws-target'), name: 'Direct job', prompt: 'Read only', schedule: { kind: 'every', everySeconds: 3600 }, enabled: false }));
    assert.equal(job.status, 'started');
    assert.ok(job.job.jobId);
    assert.equal((await remote('/peer-approvals')).approvals.length, 0);
    const request = JSON.parse(String(getDb().prepare('SELECT request FROM peer_outbound_requests WHERE request_id = ?').get(result.requestId)!.request));
    assert.equal((await remote('/peer/v1/write', { ...request, callerConnectionId: connection, machineId: (await remote('/peer/v1/capabilities')).machineId })).run.runId, result.run.runId);
    assert.equal(targetDb(db => db.prepare("SELECT COUNT(*) n FROM agent_runs WHERE title = 'Direct Run'").get())!.n, 1);
    const wakes = await pollPeerConnection(connection);
    assert.ok(wakes.includes(peerReplyWakeId(result.requestId)));
    assert.ok(wakes.includes(peerReplyWakeId(job.requestId)));
    assert.deepEqual(await pollPeerConnection(connection), []);
  } finally { await save(true); }
});

test('Run ends while caller sleeps; restart sweep returns one wake with a readable remote Run reference', async () => {
  const result = body(await startRunElsewhere(caller, { workspaceId: ref('ws-target'), task: 'Research the release', title: 'Release research', taskClass: 'research' }));
  assert.equal(result.status, 'awaiting_approval');
  const card = await cardFor(result.requestId);
  assert.equal(card.kind, 'agent_run');
  assert.equal(card.traits?.[0], 'Read only');
  assert.equal((await decide(result.requestId, 'allow')).state, 'started');
  const row = targetDb(db => db.prepare('SELECT entity_id FROM peer_inbound_requests WHERE request_id = ?').get(result.requestId));
  const runId = String(row!.entity_id);
  // The Run is the delegated subagent of the one turn Michi wrote in a thread of its own there.
  const run = targetDb(db => db.prepare('SELECT invocation_mode, completion_mode, parent_node_id, parent_turn_id, parent_message_id FROM agent_runs WHERE id = ?').get(runId))!;
  assert.equal(run.invocation_mode, 'delegated');
  const holder = String(run.parent_node_id);
  assert.deepEqual({ ...targetDb(db => db.prepare('SELECT title, workspace_id, kind FROM nodes WHERE id = ?').get(holder)) },
    { title: 'Release research', workspace_id: 'ws-target', kind: 'chat' });
  const turns = targetDb(db => db.prepare('SELECT turn_id, status, assistant_message_id FROM turns WHERE node_id = ?').all(holder));
  assert.deepEqual(turns.map(turn => ({ ...turn })), [{ turn_id: run.parent_turn_id, status: 'completed', assistant_message_id: run.parent_message_id }]);
  const asked = targetDb(db => db.prepare("SELECT content, metadata FROM messages WHERE node_id = ? AND role = 'user'").all(holder));
  assert.equal(asked.length, 1);
  assert.match(String(asked[0].content), /^\[Agent Run request\] From "Research" on [^\n]+, another machine\.[\s\S]*\n--- message ---\nResearch the release$/);
  assert.deepEqual(JSON.parse(String(asked[0].metadata)).threadMessage,
    { fromNodeId: `peer:${JSON.parse(String(getDb().prepare('SELECT request FROM peer_outbound_requests WHERE request_id = ?').get(result.requestId)!.request)).from.machineId}:n-caller`,
      fromTitle: 'Research', fromMachine: card.fromMachine, hop: 1, about: 'agent_run' });
  await remote('/test/recover', {}); // lose the in-process completion watcher, as at restart
  await finish(runId); // no caller polling while the Run finishes
  const wakes = await pollPeerConnection(connection);
  assert.deepEqual(wakes, [peerReplyWakeId(result.requestId)]);
  assert.deepEqual(await pollPeerConnection(connection), []);
  assert.equal(peerOutboundRequest(result.requestId)?.thread?.nodeId, ref(holder));
  const rendered = renderPeerReply(getWake(wakes[0])!);
  assert.ok('text' in rendered);
  assert.equal(rendered.userMetadata?.threadMessage?.fromRunId, ref(runId));
  // The result names the thread that holds the Run there: the window opens it with the Run in view.
  assert.equal(rendered.userMetadata?.threadMessage?.fromNodeId, ref(holder));
  assert.equal(rendered.userMetadata?.threadMessage?.about, 'agent_run');
  assert.equal(rendered.userMetadata?.threadMessage?.outcome, 'completed');
  assert.match(rendered.text, /The target finished the research/);
  const binding = { ownerUserId: null, workspaceId: 'ws-caller', callerNodeId: 'n-caller', backendConnectionId: 'local' };
  const inspected = await inspectPaneAnywhere(binding, { runId: ref(runId) });
  assert.equal(inspected.isError, undefined, inspected.content[0].text);
  // The pane is titled by its agent, as a local Run's is; the reply carries the Run's own title.
  assert.match(inspected.content[0].text, /status=completed/);
  assert.equal(rendered.userMetadata?.threadMessage?.fromTitle, 'Release research');
  const output = await readPaneOutputAnywhere(binding, { runId: ref(runId) });
  assert.equal(output.isError, undefined, output.content[0].text);
  assert.match(output.content[0].text, /The target finished the research/);
});

test('receipt lost after approval created a Run: recovery returns the same one', async () => {
  mode.dropAfterApproval = true;
  const result = body(await startRunElsewhere(caller, { workspaceId: ref('ws-target'), task: 'Research once', title: 'One Run', taskClass: 'research' }));
  assert.equal(result.status, 'unknown');
  const rows = targetDb(db => db.prepare("SELECT id FROM agent_runs WHERE title = 'One Run'").all());
  assert.equal(rows.length, 1);
  await pollPeerConnection(connection);
  assert.equal(peerOutboundRequest(result.requestId)?.run?.runId, ref(String(rows[0].id)));
  const request = JSON.parse(String(getDb().prepare('SELECT request FROM peer_outbound_requests WHERE request_id = ?').get(result.requestId)!.request));
  const caps = await remote('/peer/v1/capabilities');
  const retry = await remote('/peer/v1/write', { ...request, callerConnectionId: connection, machineId: caps.machineId });
  assert.equal(retry.run.runId, ref(String(rows[0].id)));
  assert.equal(targetDb(db => db.prepare("SELECT count(*) AS n FROM agent_runs WHERE title = 'One Run'").get())?.n, 1);
  // A restart that left it approved goes on from where it was: one thread, one turn, one Run.
  await remote('/test/rewind', { requestId: result.requestId });
  await remote('/test/recover', {});
  const holders = targetDb(db => db.prepare("SELECT id FROM nodes WHERE title = 'One Run'").all());
  assert.equal(holders.length, 1);
  assert.equal(targetDb(db => db.prepare('SELECT count(*) AS n FROM turns WHERE node_id = ?').get(String(holders[0].id)))?.n, 1);
  assert.equal(targetDb(db => db.prepare("SELECT count(*) AS n FROM agent_runs WHERE title = 'One Run'").get())?.n, 1);
  await finish(String(rows[0].id));
  await pollPeerConnection(connection);
});

test('scheduled job creation, decline and invalid fields', async () => {
  const args = { workspaceId: ref('ws-target'), name: 'Check release', prompt: 'Check the release', schedule: { kind: 'every', everySeconds: 3600 }, notify: true };
  const created = body(await createJobElsewhere(caller, args));
  assert.equal((await cardFor(created.requestId)).kind, 'scheduled_job');
  await decide(created.requestId, 'allow');
  const wakes = await pollPeerConnection(connection);
  assert.ok(wakes.includes(peerReplyWakeId(created.requestId)));
  const known = peerOutboundRequest(created.requestId)!;
  assert.ok(known.job?.jobId.startsWith(`remote:${connection}:`));
  assert.equal(targetDb(db => db.prepare("SELECT count(*) AS n FROM scheduled_jobs WHERE name = 'Check release'").get())?.n, 1);
  await remote('/test/rewind', { requestId: created.requestId });
  await remote('/test/recover', {});
  assert.equal(targetDb(db => db.prepare("SELECT count(*) AS n FROM scheduled_jobs WHERE name = 'Check release'").get())?.n, 1);
  assert.deepEqual(await pollPeerConnection(connection), []);
  const denied = body(await createJobElsewhere(caller, { ...args, name: 'Declined job' }));
  await decide(denied.requestId, 'deny');
  assert.ok((await pollPeerConnection(connection)).includes(peerReplyWakeId(denied.requestId)));
  assert.equal(peerOutboundRequest(denied.requestId)?.state, 'declined');
  const invalid = body(await createJobElsewhere(caller, { ...args, schedule: { kind: 'every', everySeconds: 0 } }));
  assert.equal(invalid.status, 'invalid');
  assert.equal((await remote('/peer-approvals')).approvals.length, 0);
});

test('navigation disabled after the card: neither a Run nor a job is created', async () => {
  for (const kind of ['run', 'job']) {
    await remote('/test/navigation', { enabled: true });
    const result = body(await (kind === 'run'
      ? startRunElsewhere(caller, { workspaceId: ref('ws-target'), task: 'Not allowed', taskClass: 'research' })
      : createJobElsewhere(caller, { workspaceId: ref('ws-target'), name: 'Not allowed', prompt: 'Not allowed', schedule: { kind: 'every', everySeconds: 3600 } })));
    await remote('/test/navigation', { enabled: false });
    assert.equal((await decide(result.requestId, 'allow')).state, 'failed');
    assert.equal(targetDb(db => db.prepare('SELECT state FROM peer_inbound_requests WHERE request_id = ?').get(result.requestId))?.state, 'failed');
  }
  assert.equal(targetDb(db => db.prepare("SELECT count(*) AS n FROM agent_runs WHERE task = 'Not allowed'").get())?.n, 0);
  assert.equal(targetDb(db => db.prepare("SELECT count(*) AS n FROM nodes WHERE title = 'Not allowed'").get())?.n, 0);
  assert.equal(targetDb(db => db.prepare("SELECT count(*) AS n FROM scheduled_jobs WHERE name = 'Not allowed'").get())?.n, 0);
  await remote('/test/navigation', { enabled: true });
  await pollPeerConnection(connection);
});

test('old target refuses start_run before recording or sending; unsupported arguments are coded', async () => {
  mode.lacksRun = true; configurePeerClient();
  const count = getDb().prepare('SELECT count(*) AS n FROM peer_outbound_requests').get()!.n;
  const targetCount = targetDb(db => db.prepare('SELECT count(*) AS n FROM peer_inbound_requests').get())!.n;
  const refused = await startRunElsewhere(caller, { workspaceId: ref('ws-target'), task: 'Research' });
  assert.match(refused.content[0].text, /^UNSUPPORTED:/);
  assert.equal(getDb().prepare('SELECT count(*) AS n FROM peer_outbound_requests').get()!.n, count);
  assert.equal(targetDb(db => db.prepare('SELECT count(*) AS n FROM peer_inbound_requests').get())!.n, targetCount);
  mode.lacksRun = false; configurePeerClient();
  for (const args of [{ environment: {} }, { completionMode: 'wait' }, { surface: 'thread' }]) {
    assert.match((await startRunElsewhere(caller, { workspaceId: ref('ws-target'), task: 'Research', ...args })).content[0].text, /^UNSUPPORTED:/);
  }
});

test('target rejects unresolved selectors before any card; unnamed detached Run uses target defaults', async () => {
  for (const selector of [{ taskClass: 'missing' }, { profile: 'missing' }, { agentId: 'missing' }]) {
    const result = body(await startRunElsewhere(caller, { workspaceId: ref('ws-target'), task: 'Invalid selector', ...selector }));
    assert.equal(result.status, 'invalid');
  }
  assert.equal((await remote('/peer-approvals')).approvals.length, 0);
  const result = body(await startRunElsewhere(caller, { workspaceId: ref('ws-target'), task: 'Default detached work', completionMode: 'detach' }));
  assert.equal(result.status, 'awaiting_approval');
  await decide(result.requestId, 'allow');
  const row = targetDb(db => db.prepare('SELECT entity_id FROM peer_inbound_requests WHERE request_id = ?').get(result.requestId));
  await finish(String(row!.entity_id));
  assert.deepEqual(await pollPeerConnection(connection), []);
  assert.equal(targetDb(db => db.prepare('SELECT count(*) AS n FROM peer_reply_events WHERE request_id = ?').get(result.requestId))?.n, 0);
});

for (const workspaceId of ['ws-git', 'ws-folder']) {
  for (const [access, expected] of [
    ['read', 'read'], ['worktree', 'worktree'], ['folder', 'folder'], ['full', 'full'],
    ['read_only', 'read'], ['git_worktree', workspaceId === 'ws-git' ? 'worktree' : 'folder'],
    ['scoped_write', workspaceId === 'ws-git' ? 'worktree' : 'folder'],
    ['write', workspaceId === 'ws-git' ? 'worktree' : 'folder'],
  ]) {
    test(`peer Run access ${access} reaches the target policy unchanged in ${workspaceId}`, async () => {
      const result = body(await startRunElsewhere(caller, {
        workspaceId: ref(workspaceId), task: 'Check access', taskClass: 'work', access, completionMode: 'detach',
      }));
      if (access === 'worktree' && workspaceId === 'ws-folder') {
        assert.equal(result.status, 'invalid');
        assert.match(result.error, /worktree access requires a Git workspace/);
        return;
      }
      assert.equal(result.status, 'awaiting_approval', JSON.stringify(result));
      const sent = JSON.parse(String(getDb().prepare('SELECT request FROM peer_outbound_requests WHERE request_id = ?').get(result.requestId)!.request));
      assert.equal(sent.args.run.access, access);
      const row = targetDb(db => db.prepare('SELECT payload FROM peer_inbound_requests WHERE request_id = ?').get(result.requestId))!;
      const payload = JSON.parse(String(row.payload));
      assert.equal(payload.run.access, access);
      assert.equal(payload.input.delegation.access, expected);
      const environment = expected === 'worktree' ? { version: 1, kind: 'git_worktree' }
        : { version: 1, kind: 'shared_workspace', access: expected === 'read' ? 'read_only' : 'read_write',
          ...(expected === 'full' ? { reach: 'machine' } : {}) };
      assert.deepEqual(payload.input.environment, environment);
      assert.equal((await decide(result.requestId, 'allow')).state, 'started');
      // The receiver's fixed id is the one the coordinator persisted, including after approval.
      const stored = targetDb(db => db.prepare('SELECT id, delegation FROM agent_runs WHERE id = (SELECT entity_id FROM peer_inbound_requests WHERE request_id = ?)').get(result.requestId))!;
      assert.equal(JSON.parse(String(stored.delegation)).access, expected);
      await finish(String(stored.id));
    });
  }
}

test('peer Run access and writable stay within the target policy', async () => {
  for (const access of ['worktree', 'folder', 'full']) {
    const result = body(await startRunElsewhere(caller, { workspaceId: ref('ws-git'), task: 'Exceeds target policy', taskClass: 'review', access }));
    assert.equal(result.status, 'invalid');
    assert.match(result.error, /delegation policy allows at most read/);
  }
  for (const access of ['worktree', 'folder', 'scoped_write']) {
    const result = body(await startRunElsewhere(caller, {
      workspaceId: ref('ws-git'), task: 'Scoped work', taskClass: 'scoped', access, writable: ['./docs/'], completionMode: 'detach',
    }));
    assert.equal(result.status, 'awaiting_approval', JSON.stringify(result));
    const row = targetDb(db => db.prepare('SELECT payload FROM peer_inbound_requests WHERE request_id = ?').get(result.requestId))!;
    const payload = JSON.parse(String(row.payload));
    assert.deepEqual(payload.run.writable, ['./docs/']);
    assert.deepEqual(payload.input.environment.writable, ['docs']);
    await decide(result.requestId, 'deny');
    const refused = body(await startRunElsewhere(caller, {
      workspaceId: ref('ws-git'), task: 'Outside scoped policy', taskClass: 'scoped', access, writable: ['src'],
    }));
    assert.equal(refused.status, 'invalid');
    assert.match(refused.error, /delegation policy allows at most folder in docs/);
  }
});

test('peer Run rejects unknown access at sender and receiver before recording', async () => {
  const caps = await remote('/peer/v1/capabilities');
  const sent = writeRequests;
  const count = targetDb(db => db.prepare('SELECT count(*) AS n FROM peer_inbound_requests').get())!.n;
  for (const access of ['unknown', 'toString', 42, null]) {
    const result = await startRunElsewhere(caller, { workspaceId: ref('ws-git'), task: 'Invalid access', taskClass: 'work', access });
    assert.match(result.content[0].text, /^INVALID_ARGUMENT:/);
    const received = await remote('/peer/v1/write', {
      op: 'start_run', machineId: caps.machineId, callerConnectionId: connection, requestId: randomUUID(),
      from: { machineId: randomUUID(), machineName: 'Caller', nodeId: 'n-caller', title: 'Invalid access', hop: 1 },
      args: { workspaceId: 'ws-git', text: 'Invalid access', replyReturns: false, run: { taskClass: 'work', access } },
    });
    assert.equal(received.status, 'invalid');
    assert.match(received.text, /args.run.access/);
  }
  assert.equal(writeRequests, sent);
  assert.equal(targetDb(db => db.prepare('SELECT count(*) AS n FROM peer_inbound_requests').get())!.n, count);
});

test('old target refuses unsupported Run access before sending and keeps its legacy values', async () => {
  mode.legacyAccess = true; configurePeerClient();
  try {
    const sent = writeRequests;
    const count = getDb().prepare('SELECT count(*) AS n FROM peer_outbound_requests').get()!.n;
    for (const access of ['worktree', 'folder', 'full', 'read_only', 'git_worktree']) {
      const result = await startRunElsewhere(caller, { workspaceId: ref('ws-git'), task: 'Needs new access', taskClass: 'work', access });
      assert.match(result.content[0].text, /^UNSUPPORTED:/);
      assert.match(result.content[0].text, new RegExp(`does not accept access "${access}"`));
      assert.match(result.content[0].text, /[Uu]pdat.*Michi/);
    }
    assert.equal(writeRequests, sent);
    assert.equal(getDb().prepare('SELECT count(*) AS n FROM peer_outbound_requests').get()!.n, count);
    for (const access of [undefined, 'read', 'scoped_write', 'write']) {
      const result = body(await startRunElsewhere(caller, { workspaceId: ref('ws-git'), task: 'Legacy access', taskClass: 'work', access, completionMode: 'detach' }));
      assert.equal(result.status, 'awaiting_approval', JSON.stringify(result));
      await decide(result.requestId, 'deny');
    }
  } finally { mode.legacyAccess = false; configurePeerClient(); }
});
