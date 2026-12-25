// Must precede application imports: config and credential paths are captured at load time.
import { isolatedIntegrationDataDir, resetIntegrationConfig } from './isolatedIntegrationEnvironment';
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime/internal/core/descriptors';
import { registerRuntime } from '../src/agents/registry';
import { clearAllSessions, dropSession, ensureAncestorChainLoaded, getAncestors, getSession, registerSession } from '../src/agents/sessionRegistry';
import type { AgentRuntime, AgentSession, NewAgentSessionOptions } from '../src/agents/types';
import { setupMichiRoutes } from '../src/routes/michi';
import { loadAgentConfig, updateAgentConfig } from '../src/services/agentConfig';
import { ChatManager } from '../src/services/chatManager';
import { configureRuntimeDeps, getRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { getNode, getWorkspace, listMessages } from '../src/services/dbRepository';
import { restoreSessionMode } from '../src/services/sessionRestore';
import { persistSessionState } from '../src/services/sessionStatePersistence';
import { resolveBranchBoundary } from '../src/services/branchBoundary';
import { buildFirstTurnPrefix } from '../src/agents/preamble';
import { closeDb, getDb, initDb } from '../src/services/db';

const originalEnv = { ...process.env };
let directory: string;
let server: ReturnType<typeof express.application.listen>;
let base: string;
let opened: NewAgentSessionOptions[];
let manager: ChatManager;

function session(id: string, runtimeId: string): AgentSession {
  return { id, runtimeId, getHistory: () => [], getPendingAssistant: () => undefined,
    async *send() { yield { kind: 'turn_end', stopReason: 'end_turn' }; }, async cancel() {} };
}

/** A runtime without native resume that records every session it opens; `messages` replays history as messages, like Pi. */
function runtimeNamed(id: string, historyReplay: 'preamble' | 'messages'): AgentRuntime {
  return {
    descriptor: { ...UNKNOWN_RUNTIME_DESCRIPTOR, topology: { ...UNKNOWN_RUNTIME_DESCRIPTOR.topology, historyReplay } },
    id, label: id, capabilities: { modes: false, permissions: false, models: false,
      providerModels: false, reasoning: false, supportedReasoningLevels: [], apiKeys: false,
      warmSessions: false, saveContext: false, spawnBranches: true, nativeResume: false },
    async warm() {}, async shutdown() {}, async releaseSession(sessionId) { dropSession(sessionId); },
    async newSession(opts) {
      opened.push(opts);
      return { ...session(opts.sessionId!, id), ...(id === 'codex' ? { openedHostMcpOnly: opts.hostMcpOnly === true } : {}) };
    },
  };
}

function insertMessage(id: string, nodeId: string, role: string, content: string, seq: number): void {
  getDb().prepare('INSERT INTO messages (id, node_id, role, content, seq, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, nodeId, role, content, seq, seq);
}

beforeEach(async () => {
  directory = fs.mkdtempSync(path.join(isolatedIntegrationDataDir, 'session-restore-'));
  process.env.MICHI_DATA_DIR = directory;
  delete process.env.MICHI_CLOUD;
  resetIntegrationConfig();
  closeDb(); initDb(); clearAllSessions(); loadAgentConfig();
  opened = [];
  configureRuntimeDeps({
    historyStore: { getNode, getWorkspace, listMessages, getWorkspaceInstructions: () => null,
      getBranchHistory: (childNodeId, parentNodeId, userId) => resolveBranchBoundary({ childNodeId, parentNodeId, userId })?.messages },
    dataDir: directory,
    agentConfig: { getAgentConfig: () => ({ runtime: 'codex', provider: '', modelByRuntime: {}, reasoningByRuntime: {} }),
      resolveModel: () => '', resolveReasoning: () => undefined },
  });
  registerRuntime(runtimeNamed('codex', 'preamble'));
  registerRuntime(runtimeNamed('replayer', 'messages'));
  updateAgentConfig({ runtime: 'codex' });
  getDb().prepare("INSERT INTO workspaces (id, name, cwd, created_at, updated_at) VALUES ('ws', 'W', ?, 1, 1)").run(directory);
  getDb().prepare("INSERT INTO nodes (id, workspace_id, kind, status, title, created_at) VALUES ('parent', 'ws', 'chat', 'idle', 'Caller', 1)").run();
  getDb().prepare("INSERT INTO nodes (id, workspace_id, parent_node_id, kind, status, created_at) VALUES ('child', 'ws', 'parent', 'chat', 'idle', 5)").run();
  getDb().prepare(`INSERT INTO edges (id, workspace_id, source_node_id, target_node_id, kind, created_at)
    VALUES ('branch-parent-child', 'ws', 'parent', 'child', 'branch', 5)`).run();
  insertMessage('p-question', 'parent', 'user', 'Parent question', 1);
  insertMessage('p-answer', 'parent', 'assistant', 'Parent answer', 2);
  insertMessage('c-own', 'child', 'user', 'Child question', 10);
  insertMessage('c-reply', 'child', 'assistant', 'Child answer', 11);
  const app = express();
  app.use(express.json());
  manager = new ChatManager(undefined, directory);
  app.use('/api', setupMichiRoutes(manager));
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  clearAllSessions(); __resetRuntimeDeps(); closeDb(); process.env = { ...originalEnv };
  fs.rmSync(directory, { recursive: true, force: true });
});

async function ensure(runtimeId: string): Promise<NewAgentSessionOptions> {
  const response = await fetch(`${base}/nodes/child/ensure-session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workspaceId: 'ws', cwd: directory, parentChatId: 'parent', runtimeId,
      priorMessages: [{ role: 'user', content: 'Child question' }, { role: 'assistant', content: 'Child answer' }] }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  return opened.at(-1)!;
}

async function restore(runtimeId: string): Promise<NewAgentSessionOptions> {
  getDb().prepare('UPDATE nodes SET runtime_id = ? WHERE id = ?').run(runtimeId, 'child');
  assert.ok(await manager.ensureParentSession({ ownerUserId: 'local-user', workspaceId: 'ws', nodeId: 'child' }));
  return opened.at(-1)!;
}

function inheritedText(opts: NewAgentSessionOptions): string {
  return [...(opts.mergeContexts ?? []), ...(opts.branchContext?.messages.map(message => message.content) ?? [])].join('\n');
}

function inheritsParent(opts: NewAgentSessionOptions): boolean {
  return inheritedText(opts).includes('Parent question');
}

for (const [runtimeId, replay] of [['codex', 'preamble'], ['replayer', 'messages']] as const) {
  test(`a branch the backend rebuilds on a ${replay} runtime inherits its parent as when the user opens it`, async () => {
    const restored = await restore(runtimeId);
    dropSession('child');
    const ensured = await ensure(runtimeId);
    for (const opts of [restored, ensured]) {
      assert.equal(opts.parentChatId, opts.branchContext ? 'parent' : undefined);
      assert.ok(inheritsParent(opts), 'the parent has no live session, so its stored transcript is a merge context');
      const ownAsText = (opts.mergeContexts ?? []).some((context) => context.includes('Child question'));
      if (replay === 'messages') {
        assert.deepEqual(opts.replayHistory?.map((message) => message.content), ['Child question', 'Child answer']);
        assert.equal(ownAsText, false);
      } else {
        assert.equal(opts.replayHistory, undefined);
        assert.equal(ownAsText, true);
      }
    }
  });
}

test('a workflow step reacquires an ordinary Codex branch with only host MCP, and a user reopens it with workspace MCP', async () => {
  await restore('codex');
  const step = { ownerUserId: 'local-user', workspaceId: 'ws', nodeId: 'child', hostMcpOnly: true };
  const restricted = await manager.ensureParentSession(step);
  assert.equal(restricted?.openedHostMcpOnly, true);
  assert.equal(await manager.ensureParentSession(step), restricted, 'successive steps reuse the live session');
  await ensure('codex');
  assert.deepEqual(opened.map(opts => opts.hostMcpOnly), [undefined, true, undefined]);
});

test('a preset session cap reaches the client with its runtime id', async () => {
  const crew = runtimeNamed('crew', 'preamble');
  crew.newSession = async () => { throw Object.assign(new Error('Crew concurrency cap reached'), { name: 'KiroConcurrencyError', runtimeId: 'crew' }); };
  registerRuntime(crew);
  const response = await fetch(`${base}/nodes/child/ensure-session`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workspaceId: 'ws', runtimeId: 'crew' }),
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { code: 'RUNTIME_SESSIONS_BUSY', runtimeId: 'crew', error: 'Crew concurrency cap reached' });
});

test('a live parent contributes durable history instead of its incomplete in-memory history', async () => {
  registerSession(session('parent', 'codex'));
  const restored = await restore('codex');
  assert.equal(restored.parentChatId, undefined);
  assert.equal(inheritsParent(restored), true);
});

test('a fresh branch rebuilt by the backend inherits nothing from its parent', async () => {
  getDb().prepare("UPDATE nodes SET multi_model_run_id = 'wfr_run', fresh_context = 1 WHERE id = 'child'").run();
  const restored = await restore('codex');
  assert.equal(restored.parentChatId, undefined);
  assert.equal(inheritsParent(restored), false);
});

for (const entry of ['ensure', 'background'] as const) {
  for (const live of [false, true]) {
    test(`${entry} rebuild with own turns and a ${live ? 'live' : 'closed'} parent stops at the saved cut`, async () => {
      getDb().prepare("UPDATE edges SET fork_boundary_message_id = 'p-answer' WHERE id = 'branch-parent-child'").run();
      insertMessage('p-late', 'parent', 'assistant', 'PARENT AFTER FORK', 20);
      if (live) registerSession({ ...session('parent', 'codex'),
        getHistory: () => [{ role: 'assistant', content: 'ONLY SINCE NATIVE RESTORE' }],
        getPendingAssistant: () => 'PENDING AFTER FORK' });
      const opts = entry === 'ensure' ? await ensure('codex') : await restore('codex');
      assert.ok(opts.branchContext || opts.parentChatId === undefined, 'the runtime cannot append the live parent again');
      const text = inheritedText(opts);
      assert.match(text, /Parent question/);
      assert.match(text, /Parent answer/);
      assert.match(text, /Child question/);
      assert.doesNotMatch(text, /PARENT AFTER FORK|ONLY SINCE NATIVE RESTORE|PENDING AFTER FORK/);
    });
  }

  test(`${entry} rebuild cuts both hops of a grandchild`, async () => {
    getDb().prepare("INSERT INTO nodes (id, workspace_id, kind, status, title, created_at) VALUES ('root', 'ws', 'chat', 'idle', 'Root', 0)").run();
    getDb().prepare("UPDATE nodes SET parent_node_id = 'root' WHERE id = 'parent'").run();
    insertMessage('r-early', 'root', 'user', 'ROOT BEFORE FORK', 1);
    insertMessage('r-late', 'root', 'assistant', 'ROOT AFTER FORK', 30);
    getDb().prepare("INSERT INTO edges (id, workspace_id, source_node_id, target_node_id, kind, fork_boundary_message_id) VALUES ('root-parent', 'ws', 'root', 'parent', 'branch', 'r-early')").run();
    getDb().prepare("UPDATE edges SET fork_boundary_message_id = 'p-answer' WHERE id = 'branch-parent-child'").run();
    insertMessage('p-late', 'parent', 'assistant', 'PARENT AFTER FORK', 20);
    const opts = entry === 'ensure' ? await ensure('codex') : await restore('codex');
    assert.match(inheritedText(opts), /ROOT BEFORE FORK/);
    assert.match(inheritedText(opts), /Parent answer/);
    assert.doesNotMatch(inheritedText(opts), /ROOT AFTER FORK|PARENT AFTER FORK/);
  });

  test(`${entry} legacy edge without an anchor or timestamp retains the whole-parent fallback`, async () => {
    getDb().prepare('UPDATE edges SET created_at = NULL').run();
    insertMessage('p-late', 'parent', 'assistant', 'LEGACY PARENT TAIL', 20);
    const opts = entry === 'ensure' ? await ensure('codex') : await restore('codex');
    assert.match(inheritedText(opts), /LEGACY PARENT TAIL/);
  });

  test(`${entry} fresh_context inherits no ancestor text`, async () => {
    getDb().prepare("UPDATE nodes SET fresh_context = 1 WHERE id = 'child'").run();
    const opts = entry === 'ensure' ? await ensure('codex') : await restore('codex');
    assert.equal(opts.parentChatId, undefined);
    assert.equal(inheritsParent(opts), false);
  });
}

test('ensure reports a missing explicit cut as 409 even when the child has turns', async () => {
  getDb().prepare("UPDATE nodes SET acp_session_id = 'lost' WHERE id = 'child'").run();
  getDb().prepare("UPDATE edges SET fork_boundary_message_id = 'missing' WHERE id = 'branch-parent-child'").run();
  const response = await fetch(`${base}/nodes/child/ensure-session`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workspaceId: 'ws', runtimeId: 'codex' }),
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json() as { code?: string }).code, 'BRANCH_ANCHOR_UNAVAILABLE');
  assert.equal(opened.length, 0);
});

test('a lost cut further up the chain ends the inherited text instead of refusing the restore', async () => {
  getDb().prepare("INSERT INTO nodes (id, workspace_id, kind, status, created_at) VALUES ('root', 'ws', 'chat', 'idle', 0)").run();
  getDb().prepare("UPDATE nodes SET parent_node_id = 'root' WHERE id = 'parent'").run();
  insertMessage('r-early', 'root', 'user', 'ROOT TEXT', 1);
  getDb().prepare("INSERT INTO edges (id, workspace_id, source_node_id, target_node_id, kind, fork_boundary_message_id) VALUES ('root-parent', 'ws', 'root', 'parent', 'branch', 'missing')").run();
  getDb().prepare("UPDATE nodes SET acp_session_id = 'lost' WHERE id = 'child'").run();
  const opts = await ensure('codex');
  assert.match(inheritedText(opts), /Parent question/);
  assert.doesNotMatch(inheritedText(opts), /ROOT TEXT/);
  assert.deepEqual(getAncestors('child').map(ancestor => ancestor.id), ['parent'], 'a runtime reads the same chain');
});

test('background omits a missing explicit cut instead of taking the parent tail', async () => {
  getDb().prepare("UPDATE edges SET fork_boundary_message_id = 'missing' WHERE id = 'branch-parent-child'").run();
  const opts = await restore('codex');
  assert.equal(inheritsParent(opts), false);
  assert.match(inheritedText(opts), /Child question/);
});

test('native restore gets no replay, while its live ancestor view reads all durable turns', async () => {
  const runtime = runtimeNamed('codex', 'preamble');
  runtime.capabilities.nativeResume = true;
  runtime.loadSession = async (opts) => ({ ...session(opts.sessionId!, 'codex'), nativeSessionId: 'native-parent',
    getHistory: () => [{ role: 'user', content: 'ONLY SINCE NATIVE RESTORE' }],
    getPendingAssistant: () => 'currently typing' });
  registerRuntime(runtime);
  getDb().prepare("UPDATE nodes SET runtime_id = 'codex', acp_session_id = 'native-parent' WHERE id = 'parent'").run();
  const restored = await manager.ensureParentSession({ ownerUserId: 'local-user', workspaceId: 'ws', nodeId: 'parent' });
  assert.ok(restored);
  assert.equal(opened.length, 0, 'native load never opens a replay session');
  ensureAncestorChainLoaded('parent');
  const ancestors = getAncestors('parent', true);
  assert.deepEqual(ancestors[0].getHistory().map(message => message.content), ['Parent question', 'Parent answer']);
  assert.equal(ancestors[0].getPendingAssistant(), 'currently typing');
  const prefix = buildFirstTurnPrefix({ cwd: directory, ancestors });
  assert.match(prefix, /Parent question/);
  assert.match(prefix, /currently typing/);
  assert.doesNotMatch(prefix, /ONLY SINCE NATIVE RESTORE/);
  assert.equal(getSession('parent'), restored, 'the durable view never replaces the live session');
});

test('ancestor views cut the parent and omit live pending text beyond the saved boundary', () => {
  getDb().prepare("UPDATE edges SET fork_boundary_message_id = 'p-answer' WHERE id = 'branch-parent-child'").run();
  insertMessage('p-late', 'parent', 'assistant', 'PARENT AFTER FORK', 20);
  registerSession({ ...session('parent', 'codex'), getPendingAssistant: () => 'PENDING AFTER FORK' });
  ensureAncestorChainLoaded('child');
  const ancestors = getAncestors('child');
  assert.deepEqual(ancestors[0].getHistory().map(message => message.content), ['Parent question', 'Parent answer']);
  assert.equal(ancestors[0].getPendingAssistant(), undefined);
});

test('legacy load after a runtime change uses the saved branch cut', async () => {
  getDb().prepare("UPDATE nodes SET runtime_id = 'old-runtime', acp_session_id = 'lost' WHERE id = 'child'").run();
  getDb().prepare("UPDATE edges SET fork_boundary_message_id = 'p-answer' WHERE id = 'branch-parent-child'").run();
  insertMessage('p-late', 'parent', 'assistant', 'PARENT AFTER FORK', 20);
  const runtime = runtimeNamed('codex', 'preamble');
  runtime.loadSession = async () => { throw new Error('a runtime change cannot load the old native session'); };
  registerRuntime(runtime);
  const response = await fetch(`${base}/chats/child/load`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ nodeId: 'child', cwd: directory, workspaceId: 'ws', runtimeId: 'codex' }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  const opts = opened.at(-1)!;
  assert.match(inheritedText(opts), /Parent question/);
  assert.match(inheritedText(opts), /Child question/);
  assert.doesNotMatch(inheritedText(opts), /PARENT AFTER FORK/);
});

test('a first-turn text branch keeps its parent settings and saved prefix', async () => {
  getDb().prepare("DELETE FROM messages WHERE node_id = 'child'").run();
  const response = await fetch(`${base}/nodes/child/ensure-session`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workspaceId: 'ws', cwd: directory, runtimeId: 'codex', parentChatId: 'parent' }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  const opts = opened.at(-1)!;
  assert.equal(opts.parentChatId, 'parent');
  assert.deepEqual(opts.branchContext?.messages.map(message => message.content), ['Parent question', 'Parent answer']);
});

test('cloud ancestor views use the requested owner for durable rows and live pending text', () => {
  getDb().prepare("UPDATE workspaces SET owner_user_id = 'alice' WHERE id = 'ws'").run();
  process.env.MICHI_CLOUD = '1';
  registerSession({ ...session('parent', 'codex'), getPendingAssistant: () => 'OTHER OWNER PENDING' }, 'bob');
  const allowed = getAncestors('parent', true, 'alice');
  assert.deepEqual(allowed[0].getHistory().map(message => message.content), ['Parent question', 'Parent answer']);
  assert.equal(allowed[0].getPendingAssistant(), undefined);
  assert.deepEqual(getAncestors('parent', true, 'bob'), []);
});

test('multi-model rebuilds keep their fork cut and fresh branches inherit nothing', async () => {
  getDb().prepare("UPDATE nodes SET multi_model_run_id = 'wfr_run' WHERE id = 'child'").run();
  getDb().prepare("UPDATE edges SET fork_boundary_message_id = 'p-answer' WHERE id = 'branch-parent-child'").run();
  insertMessage('p-late', 'parent', 'assistant', 'PARENT AFTER FORK', 20);
  assert.doesNotMatch(inheritedText(await restore('codex')), /PARENT AFTER FORK/);
  dropSession('child');
  getDb().prepare("UPDATE nodes SET fresh_context = 1 WHERE id = 'child'").run();
  assert.equal(inheritsParent(await restore('codex')), false);
});

test('a natively restored child does not resolve its old cut or receive a replay', async () => {
  const runtime = runtimeNamed('codex', 'preamble');
  runtime.capabilities.nativeResume = true;
  runtime.loadSession = async (opts) => {
    assert.equal(opts.replayHistory, undefined);
    assert.equal('mergeContexts' in opts, false);
    return { ...session(opts.sessionId!, 'codex'), nativeSessionId: 'native-child' };
  };
  registerRuntime(runtime);
  getDb().prepare("UPDATE nodes SET runtime_id = 'codex', acp_session_id = 'native-child' WHERE id = 'child'").run();
  getDb().prepare("UPDATE edges SET fork_boundary_message_id = 'missing' WHERE id = 'branch-parent-child'").run();
  const response = await fetch(`${base}/nodes/child/ensure-session`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workspaceId: 'ws', cwd: directory, runtimeId: 'codex' }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(opened.length, 0);
});

test('ancestor views follow durable topology through a live restored parent and cut both hops', () => {
  getDb().prepare("INSERT INTO nodes (id, workspace_id, kind, status, created_at) VALUES ('root', 'ws', 'chat', 'idle', 0)").run();
  getDb().prepare("UPDATE nodes SET parent_node_id = 'root' WHERE id = 'parent'").run();
  insertMessage('r-early', 'root', 'user', 'ROOT BEFORE FORK', 1);
  insertMessage('r-late', 'root', 'assistant', 'ROOT AFTER FORK', 30);
  getDb().prepare("INSERT INTO edges (id, workspace_id, source_node_id, target_node_id, kind, fork_boundary_message_id) VALUES ('root-parent', 'ws', 'root', 'parent', 'branch', 'r-early')").run();
  getDb().prepare("UPDATE edges SET fork_boundary_message_id = 'p-answer' WHERE id = 'branch-parent-child'").run();
  insertMessage('p-late', 'parent', 'assistant', 'PARENT AFTER FORK', 20);
  registerSession(session('parent', 'codex')); // Native restore does not reconstruct parentChatId or earlier turns.
  ensureAncestorChainLoaded('child');
  const ancestors = getAncestors('child');
  assert.deepEqual(ancestors.map(ancestor => ancestor.id), ['root', 'parent']);
  assert.deepEqual(ancestors.map(ancestor => ancestor.getHistory().map(message => message.content)),
    [['ROOT BEFORE FORK'], ['Parent question', 'Parent answer']]);
});

test('a rebuilt branch replays a parent check-in as one fact within the cut', async () => {
  getDb().prepare('UPDATE messages SET content = ?, metadata = ? WHERE id = ?').run('POST MUST NOT REPLAY',
    JSON.stringify({ companionPost: { runId: 'run1', kind: 'heartbeat', changes: [] } }), 'p-answer');
  getDb().prepare("UPDATE edges SET fork_boundary_message_id = 'p-answer' WHERE id = 'branch-parent-child'").run();
  const text = inheritedText(await restore('codex'));
  assert.match(text, /posted a check-in here at/);
  assert.doesNotMatch(text, /POST MUST NOT REPLAY/);
});

/**
 * A runtime whose sessions start in Default, as Claude's and Pi's do, natively resumed or not.
 * `refuses` names a mode it offers and cannot enter.
 */
function modalRuntime(id: string, options: { native: boolean; refuses?: string }): { runtime: AgentRuntime; picked: string[] } {
  const picked: string[] = [];
  const open = (sessionId: string): AgentSession => {
    let mode = 'default';
    return { ...session(sessionId, id), nativeSessionId: 'native-child',
      get currentModeId() { return mode; },
      getSessionState: () => ({ runtimeId: id, currentModeId: mode,
        availableModes: ['default', 'plan'].map((name) => ({ id: name, name })) }),
      async setMode(modeId) {
        picked.push(modeId);
        if (modeId === options.refuses) throw new Error(`${modeId} refused`);
        mode = modeId;
      } };
  };
  const runtime = runtimeNamed(id, 'preamble');
  runtime.capabilities.nativeResume = options.native;
  runtime.loadSession = async (opts) => open(opts.sessionId);
  runtime.newSession = async (opts) => { opened.push(opts); return open(opts.sessionId!); };
  registerRuntime(runtime);
  return { runtime, picked };
}

/** The child as a chat of `runtimeId` left in `mode`; registering a session stores its state, as in the app. */
function childLeftIn(mode: string, runtimeId = 'codex'): void {
  configureRuntimeDeps({ ...getRuntimeDeps(), onSessionStateChanged: persistSessionState });
  getDb().prepare("UPDATE nodes SET runtime_id = ?, acp_session_id = 'native-child', current_mode_id = ? WHERE id = 'child'").run(runtimeId, mode);
}

const reopen = {
  ensure: () => fetch(`${base}/nodes/child/ensure-session`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workspaceId: 'ws', cwd: directory, runtimeId: 'codex' }) }).then((response) => response.status),
  load: () => fetch(`${base}/chats/child/load`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ nodeId: 'child', cwd: directory, workspaceId: 'ws', runtimeId: 'codex' }) }).then((response) => response.status),
  background: () => manager.ensureParentSession({ ownerUserId: 'local-user', workspaceId: 'ws', nodeId: 'child' })
    .then((restored) => restored ? 200 : 404, () => 503),
};

for (const entry of ['ensure', 'load', 'background'] as const) {
  for (const native of [true, false]) {
    if (entry === 'load' && !native) continue; // a runtime without native resume loads its own way; the runtime change below rebuilds
    test(`${entry} ${native ? 'resumes' : 'rebuilds'} a chat in Plan in Plan`, async () => {
      const { picked } = modalRuntime('codex', { native });
      childLeftIn('plan');
      assert.equal(await reopen[entry](), 200);
      assert.equal(opened.length, native ? 0 : 1);
      assert.equal(getSession('child')?.currentModeId, 'plan');
      assert.equal(getNode('child')?.current_mode_id, 'plan');
      assert.equal(await reopen[entry](), 200);
      assert.deepEqual(picked, ['plan'], 'a live session keeps the mode it has');
    });
  }

  test(`${entry} keeps a chat closed, and in Plan, while the agent refuses Plan`, async () => {
    const { picked } = modalRuntime('codex', { native: true, refuses: 'plan' });
    childLeftIn('plan');
    for (const attempt of [1, 2]) {
      assert.equal(await reopen[entry](), 503);
      assert.equal(getSession('child'), undefined);
      assert.equal(getNode('child')?.current_mode_id, 'plan');
      assert.equal(picked.length, attempt);
    }
  });

  test(`${entry} opens a chat whose agent is gone in the default one`, async () => {
    modalRuntime('codex', { native: true, refuses: 'removed-agent' });
    childLeftIn('removed-agent');
    assert.equal(await reopen[entry](), 200);
    assert.equal(getNode('child')?.current_mode_id, 'default');
  });

  test(`${entry} leaves another runtime's mode behind`, async () => {
    const { picked } = modalRuntime('codex', { native: true });
    childLeftIn('plan', 'replayer');
    // A background restore stays on the node's runtime; only its engine can differ.
    if (entry === 'background') getDb().prepare("UPDATE nodes SET runtime_id = 'codex', runtime_engine = 'v3' WHERE id = 'child'").run();
    assert.equal(await reopen[entry](), 200);
    assert.deepEqual(picked, []);
  });
}

test('a mode the rebuild asks for, such as the one its Agent now names, comes before the stored one', async () => {
  const { runtime, picked } = modalRuntime('codex', { native: false });
  childLeftIn('default');
  const rebuilt = await runtime.newSession({ sessionId: 'child', cwd: directory });
  await restoreSessionMode(rebuilt, getNode('child'), 'plan');
  assert.equal(rebuilt.currentModeId, 'plan');
  assert.deepEqual(picked, ['plan']);
});
