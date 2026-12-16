import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultHost } from '../src/core/defaultHost';
import { AcpAgentSession } from '../src/adapters/kiro/AcpAgentSession';
import type { AcpAgentRuntime } from '../src/adapters/kiro/AcpAgentRuntime';
import { CodexSession } from '../src/adapters/codex/CodexSession';
import type { CodexAppServerClient } from '../src/adapters/codex/CodexAppServerClient';
import { ClaudeSession } from '../src/adapters/claude/ClaudeSession';
import { claudeAdapterOptions } from '../src/adapters/claude/claudeAdapterOptions';
import * as claudeTransport from '../src/adapters/claude/claudeSdkTransport';
import { deferred, turnAdmissionContract } from './helpers/turnAdmissionContract';

const host = () => createDefaultHost({ logLevel: 'silent' });
const slots = {
  create: () => ({ slotId: 'slot' }), dispose: async () => {},
  endpoint: () => ({ type: 'http', url: 'http://127.0.0.1:9/mcp', headers: [] }),
} as any;

async function kiroFixture() {
  let calls = 0;
  let turn = deferred();
  let started = deferred();
  const compact = deferred<boolean>();
  const compactStarted = deferred();
  const client = {
    async *prompt() {
      calls++;
      const current = turn;
      started.resolve();
      yield { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } };
      await current.promise;
      yield { sessionUpdate: 'turn_end', stopReason: 'end_turn' };
    },
    compact: async () => {
      calls++;
      compactStarted.resolve();
      return { success: await compact.promise };
    },
    steer: async () => { calls++; return { queued: true }; },
  };
  const runtime = {
    host: host(), ensureClient: async () => client, getClient: () => client,
    getCurrentMode: () => null, getCurrentModel: () => null,
  } as unknown as AcpAgentRuntime;
  const session = new AcpAgentSession('kiro', 'native', runtime, '/tmp');
  return {
    session, requests: () => calls, compactStarted: () => compactStarted.promise,
    finishCompact: (success: boolean) => compact.resolve(success),
    turnStarted: () => started.promise,
    finishTurn: () => { turn.resolve(); turn = deferred(); started = deferred(); },
  };
}

turnAdmissionContract('Kiro', kiroFixture);

test('Kiro keeps a pending compact owned when its foreground turn ends first', async () => {
  const f = await kiroFixture();
  const turn = f.session.send('first');
  await turn.next();
  const compact = f.session.compact();
  await f.compactStarted();
  f.finishTurn();
  for await (const _event of turn) { /* drain */ }
  try {
    await assert.rejects(f.session.send('before compact completion').next());
  } finally {
    f.finishCompact(true);
    await compact;
  }
});

turnAdmissionContract('Codex', async (t) => {
  let calls = 0;
  let sequence = 0;
  let nativeTurn = '';
  let started = deferred();
  const compactStarted = deferred();
  let notify!: (method: string, params: Record<string, unknown>) => void;
  const emit = (method: string, params: Record<string, unknown>) => notify(method, params);
  const client = {
    request: async (method: string) => {
      calls++;
      if (method === 'thread/compact/start') {
        if (!nativeTurn) nativeTurn = `compact-${++sequence}`;
        emit('turn/started', { turn: { id: nativeTurn } });
        compactStarted.resolve();
      }
      if (method === 'turn/start') {
        nativeTurn = `turn-${++sequence}`;
        started.resolve();
        return { turn: { id: nativeTurn } };
      }
      return {};
    },
    onNotification: (_id: string, handler: typeof notify) => { notify = handler; return () => {}; },
    onExit: () => () => {}, onGlobalNotification: () => () => {},
  } as unknown as CodexAppServerClient;
  const session = new CodexSession({
    nodeId: 'codex', threadId: 'thread', cwd: '/tmp', workspaceId: null,
    client, mcpRegistry: slots, bridge: {}, host: host(),
  });
  session.wireNotifications();
  t.after(() => session.dispose());
  const finish = (success = true) => emit('turn/completed', {
    turn: { id: nativeTurn, status: success ? 'completed' : 'failed', ...(success ? {} : { error: { message: 'synthetic compact failure' } }) },
  });
  return {
    session, requests: () => calls, compactStarted: () => compactStarted.promise,
    finishCompact: finish, turnStarted: () => started.promise,
    finishTurn: () => { finish(); started = deferred(); },
  };
});

turnAdmissionContract('Claude', async (t: TestContext) => {
  let calls = 0;
  let started = deferred();
  const compactStarted = deferred();
  let messages!: claudeTransport.ClaudeSdkTransportOptions;
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    kill: () => { queueMicrotask(() => child.emit('exit', 0, null)); return true; },
  });
  t.mock.method(claudeTransport, 'createClaudeSdkTransport', async (options: claudeTransport.ClaudeSdkTransportOptions) => {
    messages = options;
    return {
      child,
      query: { cancelAsyncMessage: async () => true },
      initialized: Promise.resolve({}),
      send: (message: any) => {
        calls++;
        if (String(message.message.content).startsWith('/compact')) compactStarted.resolve();
        else {
          messages.onMessage({ type: 'system', subtype: 'init', session_id: 'native', capabilities: ['msg_lifecycle_v1'] });
          started.resolve();
        }
      },
      close: () => {},
    } as unknown as claudeTransport.ClaudeSdkTransport;
  });
  const session = new ClaudeSession('claude', {
    nodeId: 'claude', cwd: '/tmp', workspaceId: null, mcpRegistry: slots, bridge: {},
    persistNativeIdentity: false, options: claudeAdapterOptions({ host: host(), spawnEnv: () => ({}) }),
  });
  await session.spawnFresh();
  t.after(() => session.dispose());
  const finish = () => messages.onMessage({ type: 'result', subtype: 'success', usage: { input_tokens: 1, output_tokens: 1 } });
  // Claude needs an initialized native conversation before manual compaction.
  const warm = (async () => { for await (const _event of session.send('warm')) { /* drain */ } })();
  await started.promise;
  finish();
  await warm;
  started = deferred();
  return {
    session, requests: () => calls, compactStarted: () => compactStarted.promise,
    finishCompact: (success: boolean) => {
      messages.onMessage({ type: 'system', subtype: 'status', status: null, compact_result: success ? 'success' : 'failed' });
      if (success) messages.onMessage({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 100, post_tokens: 20 } });
      finish();
    },
    turnStarted: () => started.promise,
    finishTurn: () => { finish(); started = deferred(); },
  };
});
