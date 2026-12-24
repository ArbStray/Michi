import { describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NativeResumeUnavailableError } from '../src/contract/errors';
import type { AgentTurnInput } from '../src/contract/types';
import type { RuntimeHost } from '../src/contract/host';
import type { McpSlot, McpSlotCallbacks, McpSlotProvider } from '../src/contract/mcp';
import type { NormalizedEvent } from '../src/contract/events';
import { createDefaultHost } from '../src/core/defaultHost';
import { CodexRpcError, type CodexAppServerClient, type ServerRequestHandler } from '../src/adapters/codex/CodexAppServerClient';
import { CodexRuntime } from '../src/adapters/codex/CodexRuntime';
import type { CodexSession } from '../src/adapters/codex/CodexSession';
import { CodexAuthMissingError, resetCodexBinaryCacheForTest } from '../src/adapters/codex/codexBinary';
import { createCodexTranslator } from '../src/adapters/codex/codexEventTranslator';
import {
  CODEX_HOST_MCP_SERVER, codexAccountLoginMissing,
} from '../src/adapters/codex/codexProtocol';

// Wire shapes below are the ones codex 0.165.0 sent in .probe/codex (item0c,
// item2, item3b): account/read, collaborationMode/list, plan items.

interface Request { method: string; params: Record<string, any> }

interface FakeOptions {
  accountRead?: unknown;
  modeList?: unknown | Error;
  resumeMode?: string | null;
  models?: unknown[];
  /** ensureStarted rejects with this (a failed spawn). */
  startError?: Error;
  rejectForkAnchor?: boolean;
  /** account/read rejects with this. */
  accountError?: Error;
  nativeModel?: string;
  holdCompaction?: boolean;
  compactFailure?: boolean;
  settingsError?: Error;
}

function fakeAppServer(options: FakeOptions = {}) {
  const requests: Request[] = [];
  const turnIds = new Map<string, string>();
  const handlers = new Map<string, Set<(method: string, params: Record<string, unknown>) => void>>();
  const turns = new Map<string, string[]>();
  const models = new Map<string, string>();
  const compactionModels: Array<string | undefined> = [];
  let threads = 0;
  let shutdowns = 0;
  const emit = (threadId: string, method: string, params: Record<string, unknown>) => {
    for (const handler of handlers.get(threadId) ?? []) handler(method, params);
  };
  const client = {
    ensureStarted: async () => { if (options.startError) throw options.startError; },
    request: async (method: string, params: Record<string, any>) => {
      requests.push({ method, params });
      switch (method) {
        case 'account/read':
          if (options.accountError) throw options.accountError;
          return options.accountRead ?? { account: { type: 'amazonBedrock', usesCodexManagedCredentials: false }, requiresOpenaiAuth: false };
        case 'collaborationMode/list':
          if (options.modeList instanceof Error) throw options.modeList;
          return options.modeList ?? { data: [
            { name: 'Plan', mode: 'plan', model: null, reasoning_effort: 'medium' },
            { name: 'Default', mode: 'default', model: null, reasoning_effort: null },
          ] };
        case 'thread/start': {
          const id = `thread-${++threads}`;
          models.set(id, params.model);
          return { thread: { id } };
        }
        case 'thread/read':
          return { thread: { id: params.threadId, model: options.nativeModel ?? null } };
        case 'thread/settings/update':
          if (options.settingsError) throw options.settingsError;
          models.set(params.threadId, params.model);
          return {};
        case 'thread/compact/start': {
          const id = `compact-${requests.length}`;
          turnIds.set(params.threadId, id);
          compactionModels.push(models.get(params.threadId));
          emit(params.threadId, 'turn/started', { threadId: params.threadId, turn: { id } });
          if (!options.holdCompaction) setImmediate(() => emit(params.threadId, 'turn/completed', { threadId: params.threadId, turn: {
            id, status: options.compactFailure ? 'failed' : 'completed',
            ...(options.compactFailure ? { error: { message: 'selected model cannot compact' } } : {}),
          } }));
          return {};
        }
        case 'turn/interrupt':
          setImmediate(() => emit(params.threadId, 'turn/completed', { threadId: params.threadId, turn: { id: params.turnId, status: 'interrupted' } }));
          return {};
        case 'thread/fork': {
          if (params.lastTurnId && options.rejectForkAnchor) throw new CodexRpcError(method, -32602, 'unknown field lastTurnId');
          const source = turns.get(params.threadId) ?? [];
          const copied = params.lastTurnId ? source.slice(0, source.indexOf(params.lastTurnId) + 1) : source;
          const id = `fork-${++threads}`;
          turns.set(id, copied);
          return { thread: { id, turns: copied.map(id => ({ id })) } };
        }
        case 'thread/resume':
          models.set(params.threadId, params.model);
          return { thread: { id: params.threadId }, collaborationMode: options.resumeMode === undefined || options.resumeMode === null
            ? null : { mode: options.resumeMode, settings: { model: 'test-model', reasoning_effort: null, developer_instructions: null } } };
        case 'turn/start': {
          const id = `turn-${params.threadId}-${requests.length}`;
          turnIds.set(params.threadId, id);
          turns.set(params.threadId, [...(turns.get(params.threadId) ?? []), id]);
          return { turn: { id } };
        }
        case 'model/list':
          return { data: options.models ?? [] };
        case 'config/read':
          return { config: { mcp_servers: {} }, origins: {} };
        case 'mcpServerStatus/list':
          return { data: [{ name: CODEX_HOST_MCP_SERVER, runtimeStatus: 'connected', tools: {} }] };
        default:
          return {};
      }
    },
    onNotification: (threadId: string, handler: (method: string, params: Record<string, unknown>) => void) => {
      let set = handlers.get(threadId);
      if (!set) handlers.set(threadId, (set = new Set()));
      set.add(handler);
      return () => { set.delete(handler); };
    },
    onGlobalNotification: () => () => {},
    onServerRequest: (_handler: ServerRequestHandler) => {},
    onExit: () => () => {},
    shutdown: async () => { shutdowns += 1; },
    isRunning: () => true,
  };
  const turnStarts = (threadId: string) => requests.filter((r) => r.method === 'turn/start' && r.params.threadId === threadId);
  return {
    client: client as unknown as CodexAppServerClient,
    requests,
    shutdowns: () => shutdowns,
    turnStarts,
    turns,
    compactionModels,
    count: (method: string) => requests.filter((r) => r.method === method).length,
    endTurn: (threadId: string) => emit(threadId, 'turn/completed', { threadId, turn: { id: turnIds.get(threadId), status: 'completed' } }),
  };
}

function slotProvider(): McpSlotProvider {
  let slots = 0;
  return {
    create: (parentChatId: string, cwd: string, ownerUserId: string | null, cbs: McpSlotCallbacks) =>
      ({ slotId: `slot-${++slots}`, parentChatId, cwd, ownerUserId, nodeId: null, workspaceId: null, ...cbs }) as McpSlot,
    dispose: async () => {},
    endpoint: (slotId: string) => ({ type: 'http', url: `http://127.0.0.1:1/api/mcp/${slotId}`, headers: [] }),
  } as unknown as McpSlotProvider;
}

const bridge = { spawnBranches: async () => [], saveContext: () => { throw new Error('unexpected artifact write'); }, updateContext: () => { throw new Error('unexpected artifact write'); } };

/**
 * checkAvailability looks up the Codex CLI before it reports the login state.
 * A placeholder file passed as binaryPath (the host's CODEX_CLI_BIN) satisfies
 * that lookup, so these tests do not depend on a codex install.
 */
function fakeCodexBinary(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-capabilities-bin-'));
  const binary = path.join(dir, 'codex');
  fs.writeFileSync(binary, '');
  resetCodexBinaryCacheForTest();
  t.after(() => {
    resetCodexBinaryCacheForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return binary;
}

function codexRuntime(t: TestContext, options: FakeOptions & { host?: RuntimeHost; authFileMissing?: string } = {}) {
  const server = fakeAppServer(options);
  const runtime = new CodexRuntime(
    { host: options.host ?? createDefaultHost({ logLevel: 'silent' }), bridge, mcpSlots: slotProvider(), binaryPath: fakeCodexBinary(t) },
    { client: server.client, ...(options.authFileMissing ? { authFileMissing: options.authFileMissing } : {}) },
  );
  t.after(() => runtime.shutdown());
  return { server, runtime };
}

/** Runs one turn of `session` to its end, completing it on the fake server once it started. */
async function runTurn(server: ReturnType<typeof fakeAppServer>, session: CodexSession, text = 'hello', input?: AgentTurnInput) {
  const before = server.turnStarts(session.threadId).length;
  const events: NormalizedEvent[] = [];
  const drain = (async () => { for await (const event of session.send(text, input)) events.push(event); })();
  for (let i = 0; i < 200 && server.turnStarts(session.threadId).length === before; i += 1) await new Promise((r) => setTimeout(r, 2));
  const turnStart = server.turnStarts(session.threadId).at(-1)!;
  assert.ok(turnStart, 'turn/start was sent');
  await new Promise((r) => setImmediate(r));
  server.endTurn(session.threadId);
  await drain;
  return { turnStart, events };
}

describe('Codex auth: a missing auth.json is a hint, app-server decides', () => {
  it('opens sessions for a provider that manages its own credentials (Amazon Bedrock)', async (t) => {
    const { server, runtime } = codexRuntime(t, { authFileMissing: 'No Codex auth found. Expected /home/u/.codex/auth.json.' });
    assert.deepEqual(runtime.checkAvailability(), { available: true });
    await runtime.newSession({ sessionId: 'chat-a', cwd: os.tmpdir(), model: 'test-model' });
    await runtime.newSession({ sessionId: 'chat-b', cwd: os.tmpdir(), model: 'test-model' });
    assert.equal(server.count('account/read'), 1, 'asked once per app-server process');
    assert.deepEqual(server.requests.find((r) => r.method === 'account/read')!.params, { refreshToken: false });
    assert.deepEqual(runtime.checkAvailability(), { available: true });
  });

  it('refuses the session before any thread when app-server says the OpenAI login is missing', async (t) => {
    const { server, runtime } = codexRuntime(t, {
      authFileMissing: 'No Codex auth found. Expected /home/u/.codex/auth.json.',
      accountRead: { account: null, requiresOpenaiAuth: true, workspaceRouting: null },
    });
    await assert.rejects(runtime.newSession({ sessionId: 'chat-a', cwd: os.tmpdir(), model: 'test-model' }), (err: unknown) => {
      assert.ok(err instanceof CodexAuthMissingError);
      assert.match((err as Error).message, /codex login/);
      return true;
    });
    assert.equal(server.count('thread/start'), 0);
    const availability = runtime.checkAvailability();
    assert.equal(availability.available, false);
    assert.match(availability.detail ?? '', /Codex needs a login/);
  });

  it('sends no account/read when auth.json exists', async (t) => {
    const { server, runtime } = codexRuntime(t);
    await runtime.newSession({ sessionId: 'chat-a', cwd: os.tmpdir(), model: 'test-model' });
    assert.equal(server.count('account/read'), 0);
  });

  it('reads account/read the way 0.165 answers it', () => {
    assert.equal(codexAccountLoginMissing({ account: { type: 'amazonBedrock', usesCodexManagedCredentials: false }, requiresOpenaiAuth: false }), false);
    assert.equal(codexAccountLoginMissing({ account: null, requiresOpenaiAuth: true, workspaceRouting: null }), true);
    assert.equal(codexAccountLoginMissing({ account: { type: 'apiKey' }, requiresOpenaiAuth: true }), false);
    assert.equal(codexAccountLoginMissing({}), false);
    assert.equal(codexAccountLoginMissing(null), false);
  });
});

describe('Codex Test Connection (checkHealth)', () => {
  const missingLogin = { account: null, requiresOpenaiAuth: true, workspaceRouting: null };
  const loggedIn = { account: { type: 'chatgpt', email: 'a@b.c' }, requiresOpenaiAuth: true };

  it('reports the missing login, and checkAvailability agrees', async (t) => {
    const { server, runtime } = codexRuntime(t, { accountRead: missingLogin });
    const health = await runtime.checkHealth(os.tmpdir());
    assert.equal(health.ok, false);
    assert.match(health.detail ?? '', /codex login/);
    assert.equal(runtime.checkAvailability().available, false);
    assert.deepEqual(server.requests.find((r) => r.method === 'account/read')!.params, { refreshToken: false });
  });

  it('reads the login again every time: a login made since clears the unavailable state', async (t) => {
    const options: FakeOptions = { accountRead: missingLogin };
    const { runtime } = codexRuntime(t, options);
    assert.equal((await runtime.checkHealth(os.tmpdir())).ok, false);
    assert.equal(runtime.checkAvailability().available, false);
    options.accountRead = loggedIn;
    assert.deepEqual(await runtime.checkHealth(os.tmpdir()), { ok: true });
    assert.deepEqual(runtime.checkAvailability(), { available: true });
  });

  it('is not ok when app-server cannot be started', async (t) => {
    const { runtime } = codexRuntime(t, { startError: new Error('spawn codex ENOENT') });
    assert.deepEqual(await runtime.checkHealth(os.tmpdir()), { ok: false, detail: 'spawn codex ENOENT' });
  });

  it('is not ok when the login cannot be read, but an older app-server without account/read passes', async (t) => {
    const failing = codexRuntime(t, { accountError: new Error('request timed out') });
    assert.deepEqual(await failing.runtime.checkHealth(os.tmpdir()), { ok: false, detail: 'request timed out' });
    const older = codexRuntime(t, { accountError: new CodexRpcError('account/read', -32601, 'Method not found') });
    assert.deepEqual(await older.runtime.checkHealth(os.tmpdir()), { ok: true });
  });

  it('is not ok when the codex binary is missing', async (t) => {
    const server = fakeAppServer();
    // Nothing on PATH: a codex installed on this machine must not be found.
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-capabilities-empty-'));
    const savedPath = process.env.PATH;
    process.env.PATH = emptyDir;
    // And no standard install location either (as codexBinary.test.ts does).
    const origExistsSync = fs.existsSync;
    (fs as typeof fs & { existsSync: typeof fs.existsSync }).existsSync = () => false;
    resetCodexBinaryCacheForTest();
    t.after(() => {
      (fs as typeof fs & { existsSync: typeof fs.existsSync }).existsSync = origExistsSync;
      if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath;
      resetCodexBinaryCacheForTest();
      fs.rmSync(emptyDir, { recursive: true, force: true });
    });
    const runtime = new CodexRuntime(
      { host: createDefaultHost({ logLevel: 'silent' }), bridge, mcpSlots: slotProvider(), binaryPath: path.join(os.tmpdir(), 'no-such-dir', 'codex') },
      { client: server.client },
    );
    t.after(() => runtime.shutdown());
    const health = await runtime.checkHealth(os.tmpdir());
    assert.equal(health.ok, false);
    assert.ok(health.detail);
    assert.equal(server.count('account/read'), 0);
  });

  it('never restarts the shared app-server while a session exists', async (t) => {
    const { server, runtime } = codexRuntime(t, { accountRead: loggedIn });
    await runtime.newSession({ sessionId: 'chat-a', cwd: os.tmpdir(), model: 'test-model' });
    assert.deepEqual(await runtime.checkHealth(os.tmpdir()), { ok: true });
    assert.equal(server.shutdowns(), 0);
  });
});

describe('Codex login failures are tagged for the auth banner', () => {
  it('CodexAuthMissingError carries the auth error kind', () => {
    assert.equal((new CodexAuthMissingError('x') as unknown as { acpErrorKind: string }).acpErrorKind, 'login_required');
  });
});

describe('Codex collaboration modes', () => {
  it('reports modes as a capability and lists Default and Plan from collaborationMode/list once', async (t) => {
    const { server, runtime } = codexRuntime(t);
    assert.equal(runtime.capabilities.modes, true);
    const modes = await runtime.listModes('');
    assert.deepEqual(modes.map((mode) => [mode.id, mode.label]), [['plan', 'Plan'], ['default', 'Default']]);
    assert.ok(modes.every((mode) => mode.description));
    await runtime.listModes('');
    assert.equal(server.count('collaborationMode/list'), 1);
  });

  it('lists no modes when app-server has no collaborationMode/list', async (t) => {
    const { runtime } = codexRuntime(t, { modeList: new Error('codex collaborationMode/list failed: method not found (code -32601)') });
    assert.deepEqual(await runtime.listModes(''), []);
  });

  it('sends the selected model on every turn and the chosen mode when one is set', async (t) => {
    const { server, runtime } = codexRuntime(t);
    const session = await runtime.newSession({ sessionId: 'chat-a', cwd: os.tmpdir(), model: 'test-model', reasoning: 'low' }) as CodexSession;
    const plain = await runTurn(server, session);
    assert.equal(plain.turnStart.params.model, 'test-model');
    assert.equal('collaborationMode' in plain.turnStart.params, false);
    assert.equal(session.currentModeId, null);

    await session.setMode('plan');
    assert.equal(session.currentModeId, 'plan');
    const plan = await runTurn(server, session);
    assert.equal(plan.turnStart.params.model, 'test-model');
    assert.deepEqual(plan.turnStart.params.collaborationMode, {
      mode: 'plan', settings: { model: 'test-model', reasoning_effort: 'low', developer_instructions: null },
    });
    // Codex keeps the last mode, so later turns repeat it…
    const again = await runTurn(server, session);
    assert.equal(again.turnStart.params.collaborationMode.mode, 'plan');
    // …and leaving Plan means sending Default explicitly.
    await session.setMode('default');
    const back = await runTurn(server, session);
    assert.deepEqual(back.turnStart.params.collaborationMode, {
      mode: 'default', settings: { model: 'test-model', reasoning_effort: 'low', developer_instructions: null },
    });
  });

  it('uses a model selected on a live session on its next turn', async (t) => {
    const { server, runtime } = codexRuntime(t);
    const session = await runtime.newSession({ sessionId: 'chat-a', cwd: os.tmpdir(), model: 'gpt-model' }) as CodexSession;
    await runTurn(server, session);

    await session.setModel('deepseek-model');

    const next = await runTurn(server, session);
    assert.equal(next.turnStart.params.model, 'deepseek-model');
    const compact = server.requests.findIndex(r => r.method === 'thread/compact/start');
    assert.ok(compact > 0, 'compact existing history before a downshift can call the unavailable old model');
    assert.deepEqual(server.requests[compact - 1], {
      method: 'thread/settings/update', params: { threadId: session.threadId, model: 'deepseek-model' },
    });
    assert.ok(compact < server.requests.indexOf(next.turnStart), 'admit the user prompt after compaction');
    assert.deepEqual(server.compactionModels, ['deepseek-model']);
    await runTurn(server, session);
    assert.equal(server.count('thread/compact/start'), 1, 'only compact once for a model change');
  });

  it('compacts with the selected model when resuming a thread from another model', async (t) => {
    const node = { id: 'chat-resume', workspace_id: '', kind: 'chat', status: 'idle', runtime_id: 'codex', external_session_id: 'old-thread' };
    const { server, runtime } = codexRuntime(t, { nativeModel: 'gpt-model', host: createDefaultHost({ logLevel: 'silent', nodes: [node] }) });
    const session = await runtime.loadSession({ sessionId: node.id, cwd: os.tmpdir(), model: 'deepseek-model' }) as CodexSession;
    await runTurn(server, session);
    assert.equal(server.count('thread/compact/start'), 1, 'a resumed downshift must not rely on the old model either');
  });

  it('compacts a fork from another model but leaves an unchanged resumed model alone', async (t) => {
    const node = { id: 'chat-resume', workspace_id: '', kind: 'chat', status: 'idle', runtime_id: 'codex', external_session_id: 'old-thread' };
    const { server, runtime } = codexRuntime(t, { nativeModel: 'gpt-model', host: createDefaultHost({ logLevel: 'silent', nodes: [node] }) });
    const session = await runtime.loadSession({ sessionId: node.id, cwd: os.tmpdir(), model: 'gpt-model' }) as CodexSession;
    await runTurn(server, session);
    assert.equal(server.count('thread/compact/start'), 0);
    const fork = await runtime.forkSession({ sessionId: 'fork', cwd: os.tmpdir(), model: 'deepseek-model', sourceNativeSessionId: session.threadId }) as CodexSession;
    await runTurn(server, fork);
    assert.deepEqual(server.compactionModels, ['deepseek-model']);
  });

  it('keeps the new prompt out of failed compaction and retries on the selected model', async (t) => {
    const options: FakeOptions = { compactFailure: true };
    const { server, runtime } = codexRuntime(t, options);
    const session = await runtime.newSession({ sessionId: 'chat-a', cwd: os.tmpdir(), model: 'gpt-model' }) as CodexSession;
    await runTurn(server, session);
    await session.setModel('deepseek-model');
    await assert.rejects(async () => { for await (const _ of session.send('not admitted')) { /* drain */ } }, /Could not compact/);
    assert.equal(server.count('turn/start'), 1);
    assert.equal(session.getHistory().some(message => message.content === 'not admitted'), false);
    options.compactFailure = false;
    const next = await runTurn(server, session, 'retry');
    assert.equal(next.turnStart.params.model, 'deepseek-model');
    assert.equal(next.events.filter(event => event.kind === 'turn_end').length, 1);
    assert.deepEqual(server.compactionModels, ['deepseek-model', 'deepseek-model']);
  });

  it('does not fall back to the old model when selecting the compaction model fails', async (t) => {
    const { server, runtime } = codexRuntime(t, { settingsError: new CodexRpcError('thread/settings/update', -32602, 'refused') });
    const session = await runtime.newSession({ sessionId: 'chat-a', cwd: os.tmpdir(), model: 'gpt-model' }) as CodexSession;
    await runTurn(server, session);
    await session.setModel('deepseek-model');
    await assert.rejects(async () => { for await (const _ of session.send('not admitted')) { /* drain */ } }, /refused/);
    assert.equal(server.count('turn/start'), 1);
    assert.equal(server.count('thread/compact/start'), 0);
  });

  it('selects the compaction model through resume on older supported app-servers', async (t) => {
    const { server, runtime } = codexRuntime(t, { settingsError: new CodexRpcError('thread/settings/update', -32601, 'method not found') });
    const session = await runtime.newSession({ sessionId: 'chat-a', cwd: os.tmpdir(), model: 'gpt-model' }) as CodexSession;
    await runTurn(server, session);
    await session.setModel('deepseek-model');
    await runTurn(server, session);
    assert.deepEqual(server.compactionModels, ['deepseek-model']);
    assert.equal(server.requests.find(r => r.method === 'thread/resume')?.params.model, 'deepseek-model');
  });

  it('owns and cancels model-change compaction before admitting a user turn', async (t) => {
    const options: FakeOptions = { holdCompaction: true };
    const { server, runtime } = codexRuntime(t, options);
    const session = await runtime.newSession({ sessionId: 'chat-a', cwd: os.tmpdir(), model: 'gpt-model' }) as CodexSession;
    await runTurn(server, session);
    await session.setModel('deepseek-model');
    const drain = (async () => { const events = []; for await (const event of session.send('cancelled')) events.push(event); return events; })();
    for (let i = 0; i < 200 && !server.count('thread/compact/start'); i++) await new Promise(r => setTimeout(r, 2));
    assert.equal(server.count('thread/compact/start'), 1);
    assert.equal((await session.steer('too soon')).accepted, false);
    await assert.rejects(session.send('overlap').next(), /busy/);
    assert.equal((await session.cancel()).acknowledged, true);
    assert.deepEqual(await drain, [{ kind: 'turn_end', stopReason: 'cancelled' }]);
    assert.equal(server.count('turn/start'), 1, 'cancelled input never reached native history');
    options.holdCompaction = false;
    const next = await runTurn(server, session);
    assert.equal(next.events.filter(event => event.kind === 'turn_end').length, 1);
  });

  it('refuses unknown modes and modes for the restricted assistant', async (t) => {
    const { runtime } = codexRuntime(t);
    const session = await runtime.newSession({ sessionId: 'chat-a', cwd: os.tmpdir(), model: 'test-model' }) as CodexSession;
    await assert.rejects(session.setMode('architect'), /Unknown Codex collaboration mode/);
    assert.equal(session.currentModeId, null);
    const restricted = await runtime.newSession({
      sessionId: 'chat-r', cwd: os.tmpdir(), model: 'test-model', toolProfile: { allowedToolNames: ['read_node'], restricted: true },
    }) as CodexSession;
    await assert.rejects(restricted.setMode('plan'), /default mode/);
  });

  it('keeps Plan for a thread that resumes in Plan, and adopts nothing for Default', async (t) => {
    const node = (id: string, thread: string) => ({ id, workspace_id: '', kind: 'chat', status: 'idle', runtime_id: 'codex', external_session_id: thread });
    const host = createDefaultHost({ logLevel: 'silent', nodes: [node('chat-plan', 'thread-plan')] });
    const { runtime } = codexRuntime(t, { host, resumeMode: 'plan' });
    const resumed = await runtime.loadSession({ sessionId: 'chat-plan', cwd: os.tmpdir(), model: 'test-model' }) as CodexSession;
    assert.equal(resumed.currentModeId, 'plan');

    const hostDefault = createDefaultHost({ logLevel: 'silent', nodes: [node('chat-default', 'thread-default')] });
    const { runtime: other } = codexRuntime(t, { host: hostDefault, resumeMode: 'default' });
    const plain = await other.loadSession({ sessionId: 'chat-default', cwd: os.tmpdir(), model: 'test-model' }) as CodexSession;
    assert.equal(plain.currentModeId, null);
  });

  it('carries a live parent\'s mode into its native fork', async (t) => {
    const host = createDefaultHost({ logLevel: 'silent' });
    const { runtime } = codexRuntime(t, { host });
    const parent = await runtime.newSession({ sessionId: 'chat-parent', cwd: os.tmpdir(), model: 'test-model' }) as CodexSession;
    await parent.setMode('plan');
    const child = await runtime.forkSession({
      sessionId: 'chat-child', cwd: os.tmpdir(), model: 'test-model', parentChatId: 'chat-parent', sourceNativeSessionId: parent.threadId,
    }) as CodexSession;
    assert.equal(child.currentModeId, 'plan');
  });

  it('names the parent of a native fork, and only of a fork, to the first-turn prompt', async (t) => {
    const host = createDefaultHost({ logLevel: 'silent' });
    const prefix = t.mock.method(host.prompt, 'firstTurnPrefix');
    const { runtime } = codexRuntime(t, { host });
    const parent = await runtime.newSession({ sessionId: 'chat-parent', cwd: os.tmpdir(), model: 'test-model' }) as CodexSession;
    await runtime.newSession({ sessionId: 'chat-text', cwd: os.tmpdir(), model: 'test-model', parentChatId: 'chat-parent' });
    await runtime.forkSession({
      sessionId: 'chat-child', cwd: os.tmpdir(), model: 'test-model', parentChatId: 'chat-parent', sourceNativeSessionId: parent.threadId,
    });
    assert.deepEqual(prefix.mock.calls.map((call) => call.arguments[0].nativeForkParentNodeId), [undefined, undefined, 'chat-parent']);
  });
});

describe('Codex speed tiers', () => {
  // The model/list shape codex 0.169 answers on Amazon Bedrock (serviceTiers per model).
  const ultrafast = { id: 'ultrafast', name: 'Ultrafast', description: 'The fastest available responses for latency-sensitive work.' };
  const models = [
    { id: 'fast-model', displayName: 'Fast', description: '', hidden: false, isDefault: true, supportedReasoningEfforts: [], defaultReasoningEffort: 'medium', serviceTiers: [ultrafast] },
    { id: 'plain-model', displayName: 'Plain', description: '', hidden: false, isDefault: false, supportedReasoningEfforts: [], defaultReasoningEffort: 'medium', serviceTiers: [] },
  ];

  it('lists the tiers a model offers, and none for a model without', async (t) => {
    const { runtime } = codexRuntime(t, { models });
    const listed = await runtime.listModels();
    assert.deepEqual(listed.find((model) => model.id === 'fast-model')?.serviceTiers, [ultrafast]);
    assert.equal('serviceTiers' in listed.find((model) => model.id === 'plain-model')!, false);
  });

  it('says which models read no images, from their own inputModalities; an older app-server says nothing', async (t) => {
    const { runtime } = codexRuntime(t, { models: [
      { ...models[0], inputModalities: ['text'] },
      { ...models[1], inputModalities: ['text', 'image'] },
      { ...models[1], id: 'old-model' },
    ] });
    const listed = await runtime.listModels();
    assert.equal(listed.find((model) => model.id === 'fast-model')?.imageInput, false);
    assert.equal('imageInput' in listed.find((model) => model.id === 'plain-model')!, false);
    assert.equal('imageInput' in listed.find((model) => model.id === 'old-model')!, false);
  });

  it('sends the chosen tier when available and explicitly falls back to standard when unavailable', async (t) => {
    let chosen: string | null | undefined = 'ultrafast';
    const host = createDefaultHost({ logLevel: 'silent', serviceTier: () => chosen });
    const { server, runtime } = codexRuntime(t, { models, host });
    await runtime.listModels();
    const fast = await runtime.newSession({ sessionId: 'chat-a', cwd: os.tmpdir(), model: 'fast-model' }) as CodexSession;
    assert.equal((await runTurn(server, fast)).turnStart.params.serviceTier, 'ultrafast');
    chosen = null;
    assert.equal((await runTurn(server, fast)).turnStart.params.serviceTier, 'default', 'a tier in the Codex config cannot apply unseen');
    chosen = 'priority';
    assert.equal((await runTurn(server, fast)).turnStart.params.serviceTier, 'default', 'a tier the model does not list');
    chosen = undefined;
    assert.equal('serviceTier' in (await runTurn(server, fast)).turnStart.params, false, 'no chat: the Codex config decides');

    chosen = 'ultrafast';
    const plain = await runtime.newSession({ sessionId: 'chat-b', cwd: os.tmpdir(), model: 'plain-model' }) as CodexSession;
    assert.equal((await runTurn(server, plain)).turnStart.params.serviceTier, 'default');
    chosen = null;
    assert.equal('serviceTier' in (await runTurn(server, plain)).turnStart.params, false);
    chosen = undefined;
    assert.equal('serviceTier' in (await runTurn(server, plain)).turnStart.params, false);
  });
});

describe('Codex goals stay off in every Michi thread', () => {
  it('turns goals off on thread/start, thread/resume and thread/fork, ordinary and restricted', async (t) => {
    const host = createDefaultHost({ logLevel: 'silent', nodes: [{ id: 'chat-old', workspace_id: '', kind: 'chat', status: 'idle', runtime_id: 'codex', external_session_id: 'thread-old' }] });
    const { server, runtime } = codexRuntime(t, { host });
    const parent = await runtime.newSession({ sessionId: 'chat-a', cwd: os.tmpdir(), model: 'test-model' }) as CodexSession;
    await runtime.forkSession({ sessionId: 'chat-b', cwd: os.tmpdir(), model: 'test-model', parentChatId: 'chat-a', sourceNativeSessionId: parent.threadId });
    await runtime.loadSession({ sessionId: 'chat-old', cwd: os.tmpdir(), model: 'test-model' });
    for (const method of ['thread/start', 'thread/fork', 'thread/resume']) {
      const request = server.requests.find((r) => r.method === method)!;
      assert.equal(request.params.config.features.goals, false, `${method} turns goals off`);
    }
    assert.deepEqual(server.requests.find((r) => r.method === 'thread/start')!.params.config.features, { goals: false });
    await runtime.newSession({ sessionId: 'chat-r', cwd: os.tmpdir(), model: 'test-model', toolProfile: { allowedToolNames: ['read_node'], restricted: true } });
    assert.equal(server.requests.filter((r) => r.method === 'thread/start').at(-1)!.params.config.features.goals, false, 'restricted thread/start turns goals off');
  });
});

describe('Codex memories in the sessions of a host that keeps memory itself', () => {
  const oldChat = { id: 'chat-old', workspace_id: '', kind: 'chat', status: 'idle', runtime_id: 'codex', external_session_id: 'thread-old' };
  const opened = async (t: TestContext, host: RuntimeHost) => {
    const { server, runtime } = codexRuntime(t, { host });
    const parent = await runtime.newSession({ sessionId: 'chat-a', cwd: os.tmpdir(), model: 'test-model' }) as CodexSession;
    await runtime.forkSession({ sessionId: 'chat-b', cwd: os.tmpdir(), model: 'test-model', parentChatId: 'chat-a', sourceNativeSessionId: parent.threadId });
    await runtime.loadSession({ sessionId: 'chat-old', cwd: os.tmpdir(), model: 'test-model' });
    return server;
  };

  it('reads and writes none: memories off in every thread config, and a resumed thread\'s stored mode set off', async (t) => {
    const nativeMemory = t.mock.fn((_runtimeId: string, _userId?: string | null) => false);
    const host = createDefaultHost({ logLevel: 'silent', nodes: [oldChat], ports: { config: { features: { workflows: () => false, nativeMemory } } } });
    const server = await opened(t, host);
    for (const method of ['thread/start', 'thread/fork', 'thread/resume']) {
      assert.deepEqual(server.requests.find((r) => r.method === method)!.params.config.memories, { generate_memories: false, use_memories: false }, method);
    }
    // New and forked threads take their memory mode from the config; a resumed one keeps the mode it started with.
    assert.deepEqual(server.requests.filter((r) => r.method === 'thread/memoryMode/set').map((r) => r.params), [{ threadId: 'thread-old', mode: 'disabled' }]);
    assert.ok(nativeMemory.mock.calls.length > 0 && nativeMemory.mock.calls.every((call) => call.arguments[0] === 'codex'));
  });

  it('opens a resumed thread when the app-server lacks thread/memoryMode/set', async (t) => {
    const host = createDefaultHost({ logLevel: 'silent', nodes: [oldChat], ports: { config: { features: { workflows: () => false, nativeMemory: () => false } } } });
    const { server, runtime } = codexRuntime(t, { host });
    const client = server.client as unknown as { request: (method: string, params: unknown, timeoutMs?: number) => Promise<unknown> };
    const request = client.request;
    client.request = async (method, params, timeoutMs) => {
      if (method === 'thread/memoryMode/set') throw new Error('method not found: thread/memoryMode/set');
      return request(method, params, timeoutMs);
    };
    const session = await runtime.loadSession({ sessionId: 'chat-old', cwd: os.tmpdir(), model: 'test-model' }) as CodexSession;
    assert.equal(session.threadId, 'thread-old');
  });

  it('leaves Codex memories as configured for a host without the port', async (t) => {
    const server = await opened(t, createDefaultHost({ logLevel: 'silent', nodes: [oldChat] }));
    for (const method of ['thread/start', 'thread/fork', 'thread/resume']) {
      assert.equal(server.requests.find((r) => r.method === method)!.params.config.memories, undefined, method);
    }
    assert.equal(server.count('thread/memoryMode/set'), 0);
  });
});

describe('Codex Plan-mode output', () => {
  const plan = (text: string, id = 'turn-1-plan') => ({ threadId: 't', turnId: 'turn-1', item: { type: 'plan', id, text } });

  it('shows the completed proposed plan as answer text, separated from other messages', () => {
    const events: NormalizedEvent[] = [];
    const translator = createCodexTranslator((event) => events.push(event));
    translator.feed('item/agentMessage/delta', { threadId: 't', turnId: 'turn-1', itemId: 'msg-1', delta: 'Exploring first.' });
    translator.feed('item/started', plan(''));
    translator.feed('item/plan/delta', { threadId: 't', turnId: 'turn-1', itemId: 'turn-1-plan', delta: 'draft that may differ' });
    translator.feed('item/completed', plan('Create `a.txt` containing hello.\n'));
    translator.feed('item/agentMessage/delta', { threadId: 't', turnId: 'turn-1', itemId: 'msg-2', delta: 'Switch to Default to apply it.' });
    const text = events.filter((event) => event.kind === 'chunk').map((event) => (event as { text: string }).text).join('');
    assert.equal(text, 'Exploring first.\n\nCreate `a.txt` containing hello.\n\n\nSwitch to Default to apply it.');
    assert.ok(!text.includes('draft'), 'plan deltas are not shown');
  });

  it('shows nothing for an empty plan item', () => {
    const events: NormalizedEvent[] = [];
    const translator = createCodexTranslator((event) => events.push(event));
    translator.feed('item/completed', plan('  '));
    assert.deepEqual(events, []);
  });
});

// The 0.171 app-server probe returned turns through lastTurnId, inclusive.
describe('Codex historical forks', () => {
  async function parentWithReplies(t: TestContext, options: FakeOptions = {}) {
    const host = createDefaultHost({ logLevel: 'silent', workspaces: [{ id: 'ws', owner_user_id: null }],
      nodes: [{ id: 'parent', workspace_id: 'ws', kind: 'chat', status: 'idle', runtime_id: 'codex', external_session_id: 'thread-1' }] });
    const { runtime, server } = codexRuntime(t, { host, ...options });
    const opts = { cwd: os.tmpdir(), model: 'm', workspaceId: 'ws' };
    const parent = await runtime.newSession({ ...opts, sessionId: 'parent' }) as CodexSession;
    for (const reply of ['A', 'B']) {
      await runTurn(server, parent, `remember ${reply}`, { assistantMessageId: `reply-${reply}`, userMessageId: `prompt-${reply}` });
    }
    const fork = (anchorMessageId: string, parentChatId = 'parent', sourceNativeSessionId = parent.threadId) =>
      runtime.forkSession({ ...opts, sessionId: 'child', parentChatId, sourceNativeSessionId, anchorMessageId });
    return { fork, server, parent };
  }

  it('copies through reply A and excludes B', async t => {
    const { fork, server, parent } = await parentWithReplies(t);
    const child = await fork('reply-A');
    const [turnA, turnB] = server.turns.get(parent.threadId)!;
    assert.ok(turnB && turnB !== turnA);
    assert.equal(server.requests.find(r => r.method === 'thread/fork')?.params.lastTurnId, turnA);
    assert.deepEqual(server.turns.get(child.nativeSessionId!), [turnA]);
  });

  for (const [boundary, message, node, thread] of [
    ['old message without an anchor', 'old-reply', 'parent', 'thread-1'],
    ['another parent', 'reply-A', 'other-parent', 'thread-1'],
    ['another native thread', 'reply-A', 'parent', 'other-thread'],
    ['user message', 'prompt-A', 'parent', 'thread-1'],
  ]) {
    it(`selects exact-text fallback for ${boundary} while the bound reply still forks`, async t => {
      const { fork, server } = await parentWithReplies(t);
      await assert.rejects(fork(message, node, thread), NativeResumeUnavailableError);
      assert.equal(server.count('thread/fork'), 0);
      await fork('reply-A');
      assert.equal(server.count('thread/fork'), 1);
    });
  }

  it('selects text fallback when the server rejects lastTurnId without retrying a latest-state fork', async t => {
    const { fork, server } = await parentWithReplies(t, { rejectForkAnchor: true });
    await assert.rejects(fork('reply-A'), NativeResumeUnavailableError);
    assert.equal(server.count('thread/fork'), 1);
    assert.ok(server.requests.find(r => r.method === 'thread/fork')?.params.lastTurnId);
  });
});
