// The target side of cross-machine writes (services/crossMachine/peerInbound.ts), in one process:
// what a restart leaves half done goes on from the step it reached, and Allow once checks the
// workspace again before anything starts. The two-backend acceptance is
// crossMachineWrites.integration.test.ts.
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createDurableTurn, type PeerWriteResponseV1 } from 'michi-shared';
import { closeDb, getDb, initDb } from '../src/services/db';
import { beginTurn } from '../src/services/dbRepository';
import { configurePeerInbound, decidePeerApproval, listPeerApprovals, pullPeerReplies, resumePeerWrites, runPeerWrite } from '../src/services/crossMachine/peerInbound';
import type { AgentSession } from '../src/agents/types';
import type { StartRequestedSelfTurnArgs } from '../src/agents/chatHub';
import { getMichiConnectionConfigPath } from '../src/services/configPaths';
import { updateJsonConfig } from '../src/services/jsonConfigStore';
import { setupPeerRoutes } from '../src/routes/peer';
import { offerUiTokenToParent } from '../src/services/uiToken';

const SOURCE = '11111111-2222-4333-8444-555555555555';
let tmpDir: string;
let starts: StartRequestedSelfTurnArgs[];
let opens: number;

/** Opens a session and starts the turn, writing its turns row as ChatHub does. */
function workingMessaging(onOpen: () => Promise<void> = async () => {}) {
  return {
    startWaitMs: 200,
    acquireRestoreLock: async () => () => {},
    ensureSession: async ({ nodeId }: { nodeId: string }) => {
      opens += 1;
      await onOpen();
      return { id: nodeId, runtimeId: 'pi' } as unknown as AgentSession;
    },
    startTurn: async (args: StartRequestedSelfTurnArgs) => {
      starts.push(args);
      const workspaceId = (getDb().prepare('SELECT workspace_id FROM nodes WHERE id = ?').get(args.nodeId) as { workspace_id: string }).workspace_id;
      beginTurn(createDurableTurn({ turnId: args.turnId, assistantId: `a-${args.turnId}`, nodeId: args.nodeId, workspaceId, displayUserText: args.text, startedAt: Date.now() }));
      return { turnId: args.turnId, assistantId: `a-${args.turnId}`, done: new Promise<void>(() => {}), existing: false };
    },
  };
}

const startThread = (requestId: string, text = 'Run the soak test r4.') => ({
  op: 'start_thread', machineId: 'unused', callerConnectionId: 'conn-mac', requestId,
  from: { machineId: SOURCE, machineName: 'Mac', nodeId: 'n-mac-src', title: 'Release prep', hop: 1 },
  args: { workspaceId: 'ws-dev', text, title: 'Soak test r4', replyReturns: true },
});

function count(sql: string, ...params: Array<string | number>): number {
  return Number((getDb().prepare(sql).get(...params) as { n: number }).n);
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-peer-inbound-'));
  process.env.MICHI_DATA_DIR = tmpDir;
  closeDb();
  initDb();
  updateJsonConfig(getMichiConnectionConfigPath(), config => ({ ...config, crossMachine: { requireApproval: true } }));
  getDb().prepare("INSERT INTO workspaces (id, name, settings, created_at, updated_at) VALUES ('ws-dev', 'michi-dev', NULL, 1, 1)").run();
  starts = [];
  opens = 0;
  configurePeerInbound({
    messaging: workingMessaging(),
    worktrees: { prepare: async () => null, discard: async () => {}, ensureCwd: async () => null },
    threadProfile: async () => ({ providerId: null, modelId: null, reasoning: null }),
  });
});

afterEach(() => {
  configurePeerInbound();
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('peer writes on the target', () => {
  test('only the UI can change this machine\'s approval policy', async () => {
    let token = '';
    offerUiTokenToParent({ send: (message: unknown) => { token = (message as { token: string }).token; return true; } });
    const app = express();
    app.use(express.json());
    app.use('/api', setupPeerRoutes());
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const url = `http://127.0.0.1:${address.port}/api/cross-machine-settings`;
    const save = (headers: Record<string, string>) => fetch(url, {
      method: 'PATCH', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ requireApproval: false }),
    });
    try {
      assert.equal((await save({})).status, 403);
      assert.deepEqual(await (await fetch(url)).json(), { requireApproval: true });
      assert.equal((await save({ 'x-michi-ui-token': token })).status, 200);
      assert.deepEqual(await (await fetch(url)).json(), { requireApproval: false });
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  test('new requests start without approval by default and a repeated request starts only once', async () => {
    updateJsonConfig(getMichiConnectionConfigPath(), ({ crossMachine: _removed, ...config }) => config);
    const request = startThread('req-default-001');
    const first = await runPeerWrite('conn-mac', request);
    assert.equal(first.state, 'started');
    assert.deepEqual(listPeerApprovals(), []);
    assert.equal(starts.length, 1);
    assert.deepEqual(await runPeerWrite('conn-mac', request), first);
    assert.equal(starts.length, 1);
  });

  test('turning approval off starts new work but leaves an existing pending request for its user', async () => {
    const pending = await runPeerWrite('conn-mac', startThread('req-pending-001'));
    assert.equal(pending.state, 'awaiting_approval');
    updateJsonConfig(getMichiConnectionConfigPath(), config => ({ ...config, crossMachine: { requireApproval: false } }));
    const started = await runPeerWrite('conn-mac', startThread('req-disabled-001'));
    assert.equal(started.state, 'started');
    assert.equal(listPeerApprovals().length, 1);
    assert.equal((await runPeerWrite('conn-mac', startThread('req-pending-001'))).state, 'awaiting_approval');
    assert.equal(starts.length, 1);
  });

  test('unreadable settings keep approval enabled without overwriting the config', async () => {
    const config = getMichiConnectionConfigPath();
    for (const [index, text] of ['{invalid', '{"crossMachine":null}', '{"crossMachine":false}', '{"crossMachine":[]}', '{"crossMachine":{"requireApproval":"false"}}'].entries()) {
      fs.writeFileSync(config, text);
      assert.equal((await runPeerWrite('conn-mac', startThread(`req-bad-config-${index}`))).state, 'awaiting_approval');
      assert.equal(starts.length, 0);
      assert.equal(fs.readFileSync(config, 'utf8'), text);
    }
  });

  test('a restart that left the thread made and its first turn missing starts only that turn, in the same thread', async () => {
    const asked = await runPeerWrite('conn-mac', startThread('req-restart-0001')) as PeerWriteResponseV1;
    assert.equal(asked.state, 'awaiting_approval');
    const [card] = listPeerApprovals();
    assert.equal(card.fromMachine, 'Mac');
    assert.equal(card.workspaceName, 'michi-dev');

    // The process goes down after the thread is made, before its session opens.
    let crashed!: () => void;
    const down = new Promise<void>((resolve) => { crashed = resolve; });
    configurePeerInbound({
      messaging: workingMessaging(() => { crashed(); return new Promise<void>(() => {}); }),
      worktrees: { prepare: async () => null, discard: async () => {}, ensureCwd: async () => null },
      threadProfile: async () => ({ providerId: null, modelId: null, reasoning: null }),
    });
    void decidePeerApproval(card.id, 'allow');
    await down;
    const row = getDb().prepare('SELECT node_id, tree_id, turn_id, state FROM peer_inbound_requests').get() as { node_id: string; tree_id: string; turn_id: string; state: string };
    assert.equal(row.state, 'approved');
    assert.equal(count('SELECT COUNT(*) AS n FROM nodes WHERE id = ?', row.node_id), 1, 'the thread was made');
    assert.equal(count('SELECT COUNT(*) AS n FROM turns WHERE node_id = ?', row.node_id), 0, 'its first turn was not');

    // The next process resumes it: the missing turn, with the id the row fixed, in that thread.
    configurePeerInbound({
      messaging: workingMessaging(),
      worktrees: { prepare: async () => { throw new Error('the thread exists: no worktree is made again'); }, discard: async () => {}, ensureCwd: async () => null },
      threadProfile: async () => ({ providerId: null, modelId: null, reasoning: null }),
    });
    await resumePeerWrites();
    assert.deepEqual(starts.map((start) => [start.nodeId, start.turnId]), [[row.node_id, row.turn_id]]);
    assert.equal(count('SELECT COUNT(*) AS n FROM nodes WHERE workspace_id = ?', 'ws-dev'), 1, 'still one thread');
    assert.equal(count('SELECT COUNT(*) AS n FROM trees WHERE workspace_id = ?', 'ws-dev'), 1);
    assert.equal((getDb().prepare('SELECT state FROM peer_inbound_requests').get() as { state: string }).state, 'started');

    // Again, and the same request again: nothing more starts, and it is the same thread.
    await resumePeerWrites();
    const again = await runPeerWrite('conn-mac', startThread('req-restart-0001')) as PeerWriteResponseV1;
    assert.equal(starts.length, 1);
    assert.equal(again.state, 'started');
    assert.equal(again.thread?.nodeId, `remote:conn-mac:${row.node_id}`);
    assert.equal(again.thread?.turnId, row.turn_id);
  });

  test('a restart after the first turn began only marks it started', async () => {
    await runPeerWrite('conn-mac', startThread('req-began-00001'));
    const [card] = listPeerApprovals();
    await decidePeerApproval(card.id, 'allow');
    assert.equal(starts.length, 1);
    // As if the process went down between the turn's begin and the row's state.
    getDb().prepare("UPDATE peer_inbound_requests SET state = 'approved'").run();
    configurePeerInbound({ messaging: workingMessaging(), worktrees: { prepare: async () => null, discard: async () => {}, ensureCwd: async () => null }, threadProfile: async () => ({ providerId: null, modelId: null, reasoning: null }) });
    await resumePeerWrites();
    assert.equal(starts.length, 1, 'no second turn');
    assert.equal(opens, 1, 'no session opened for a turn that exists');
    assert.equal((getDb().prepare('SELECT state FROM peer_inbound_requests').get() as { state: string }).state, 'started');
  });

  test('Allow once checks the workspace again: one that stopped letting AI in starts nothing, and the asking machine is told', async () => {
    await runPeerWrite('conn-mac', startThread('req-recheck-001'));
    const [card] = listPeerApprovals();
    // While the card waited, the user turned "Let AI navigate this workspace" off.
    getDb().prepare("UPDATE workspaces SET settings = ? WHERE id = 'ws-dev'").run(JSON.stringify({ aiGlobalContext: false }));
    const decided = await decidePeerApproval(card.id, 'allow');
    assert.deepEqual(decided, { status: 'decided', state: 'failed' });
    assert.equal(starts.length, 0);
    assert.equal(count("SELECT COUNT(*) AS n FROM nodes WHERE workspace_id = 'ws-dev'"), 0, 'no thread');
    const [event] = pullPeerReplies(SOURCE, 0);
    assert.equal(event.outcome, 'not_started');
    assert.match(event.text, /Let AI navigate this workspace/);
    assert.deepEqual(listPeerApprovals(), [], 'the card is gone');
  });

  test('a confirmed reply event is dropped, and a later pull does not bring it again', async () => {
    await runPeerWrite('conn-mac', startThread('req-confirm-001'));
    await decidePeerApproval(listPeerApprovals()[0].id, 'deny');
    const [event] = pullPeerReplies(SOURCE, 0);
    assert.equal(event.outcome, 'declined');
    assert.equal(pullPeerReplies(SOURCE, 0).length, 1, 'kept until the caller confirms it');
    assert.deepEqual(pullPeerReplies(SOURCE, event.seq), []);
    assert.equal(count('SELECT COUNT(*) AS n FROM peer_reply_events'), 0);
  });
});
