/**
 * Cross-runtime scenario replay: one user scenario (fixtures/runtimeScenarios/<name>/input.ts)
 * runs against every runtime's real adapter. Each runtime's
 * `<runtime>_transcript.ndjson` scripts its native peer, line by line:
 *
 *   expect_outbound  the next JSONL frame the adapter writes, compared exactly
 *   emit_inbound     a native frame the peer sends back
 *   runtime_exit     the peer process exits (always last)
 *
 * The NormalizedEvents the session yields go through Michi's SSE mapping
 * (toChatStreamEvent) and are compared with `<runtime>_expected.json` after
 * normalizeSse. A runtime without a transcript fails; nothing is skipped.
 *
 * The native peer is the existing ScriptedClaudeChild stdio pair, for every
 * runtime: the Codex and ACP clients read and write it exactly as they
 * would a spawned codex app-server or kiro-cli. Claude's SDK controls, which
 * claudeSdkFixture keeps off the wire, are transcript frames with an `sdk`
 * key: an outbound `interrupt` or `permission_result`, an inbound `authorize`
 * (the CLI's can_use_tool request, as the SDK hands it to canUseTool).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { TestContext } from 'node:test';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createDefaultHost, type AgentSession, type CancelAck, type RuntimeDescriptor } from 'michi-runtime';
import { AcpAgentRuntime } from 'michi-runtime/internal/adapters/kiro/AcpAgentRuntime';
import { createAcpRegistryRuntime, type AcpAgentReceipt } from 'michi-runtime/internal/adapters/acpRegistry/index';
import { CodexAppServerClient } from 'michi-runtime/internal/adapters/codex/CodexAppServerClient';
import { CodexRuntime } from 'michi-runtime/internal/adapters/codex/CodexRuntime';
import { CLAUDE_RUNTIME_DESCRIPTOR } from 'michi-runtime/internal/adapters/claude/claudeDescriptor';
import { toChatStreamEvent, type ChatStreamEvent } from '../../src/routes/chatStreamEvents';
import { fakeMcpRegistry } from './fakeMcpRegistry';
import { claudeTestOptions } from './claudeTestOptions';
import { newScriptedSession, restoreClaudeSpawn, ScriptedClaudeChild, stubClaudeSpawn } from './claudeScriptedChild';

/** What the user does in a scenario; the same for every runtime. */
export interface ScenarioInput {
  text: string;
  /** approve / deny: answer the first permission_request with its allow_once / reject_once option. cancel: Stop at the first chunk. */
  action?: 'approve' | 'deny' | 'cancel';
}

/**
 * acp-fake: an ACP Registry agent (runtime/src/adapters/acpRegistry) built
 * from an installed receipt, speaking the plain ACP spec; its transcript is
 * the scripted agent's side.
 */
export const scenarioRuntimes = ['claude', 'codex', 'kiro-v3', 'acp-fake'] as const;
export type ScenarioRuntime = typeof scenarioRuntimes[number];

type Entry =
  | { type: 'expect_outbound'; message: unknown }
  | { type: 'emit_inbound'; message: Record<string, any> }
  | { type: 'runtime_exit'; code: number };

export interface ScenarioResult {
  /** The normalised SSE sequence. */
  events: unknown;
  descriptor: RuntimeDescriptor;
  cancelAck?: CancelAck;
}

const ID_KEYS = /^(requestId|toolCallId|sessionId|turnId|interactionId|messageId|assistantMessageId)$/;
// session_state.version is a clock reading (Date.now()).
const TIME_KEYS = /^(at|startedAt|endedAt|timestamp|turnDurationMs|durationMs|elapsedMs|version)$/;

/**
 * Ids become `<id-N>` in order of first appearance, so equal ids stay equal
 * across frames; times become `<time>`. Nothing is dropped or reordered.
 */
export function normalizeSse(events: ChatStreamEvent[]): unknown {
  const ids = new Map<unknown, string>();
  function visit(value: unknown, key = ''): unknown {
    if (ID_KEYS.test(key) && value !== null && value !== undefined) {
      if (!ids.has(value)) ids.set(value, `<id-${ids.size + 1}>`);
      return ids.get(value);
    }
    if (TIME_KEYS.test(key) && typeof value === 'number') return '<time>';
    if (Array.isArray(value)) return value.map((item) => visit(item));
    if (value && typeof value === 'object') return Object.fromEntries(
      Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, visit(v, k)]),
    );
    return value;
  }
  return visit(events);
}

export function readTranscript(file: string): Entry[] {
  assert.ok(fs.existsSync(file), `Missing runtime transcript: ${file}`);
  const entries = fs.readFileSync(file, 'utf8').trim().split('\n').map((line, i) => {
    const entry = JSON.parse(line);
    assert.ok(['expect_outbound', 'emit_inbound', 'runtime_exit'].includes(entry.type), `${file}:${i + 1}: unknown entry type ${entry.type}`);
    return entry as Entry;
  });
  assert.equal(entries.at(-1)?.type, 'runtime_exit', `${file}: must end with runtime_exit`);
  assert.equal(entries.filter((entry) => entry.type === 'runtime_exit').length, 1, `${file}: one runtime_exit`);
  return entries;
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Plays a transcript on a ScriptedClaudeChild. `"$id:<name>"` in an outbound
 * frame binds whatever the adapter sent there (a JSON-RPC id, a uuid); the
 * same token in a later frame stands for it. `"$cwd"` is the scenario's cwd.
 * Every other outbound field is compared exactly.
 */
class Replay {
  readonly child = new ScriptedClaudeChild();
  private readonly sdkOutbound: unknown[] = [];
  private readonly bindings = new Map<string, unknown>();
  private cursor = 0;
  constructor(private readonly entries: Entry[], private readonly cwd: string, private readonly file: string) {}

  /** A Claude SDK control the session used, recorded as an outbound frame. */
  recordSdk(message: unknown): void { this.sdkOutbound.push(message); }

  private where(): string { return `${this.file}:${this.cursor + 1}`; }

  private substitute(value: any, actual?: any, bind = false): any {
    if (value === '$cwd') return this.cwd;
    if (typeof value === 'string' && value.startsWith('$id:')) {
      if (bind && !this.bindings.has(value)) this.bindings.set(value, actual);
      assert.ok(this.bindings.has(value), `${this.where()}: ${value} is used before an outbound frame binds it`);
      return this.bindings.get(value);
    }
    if (Array.isArray(value)) return value.map((v, i) => this.substitute(v, actual?.[i], bind));
    if (value && typeof value === 'object') return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, this.substitute(v, actual?.[k], bind)]),
    );
    return value;
  }

  private nextOutbound(): unknown | undefined {
    return this.child.lines.length ? this.child.lines.shift() : this.sdkOutbound.shift();
  }

  /** Plays up to (not including) runtime_exit. */
  async play(sdkInbound: (message: Record<string, any>) => void): Promise<void> {
    const deadline = Date.now() + 4_000;
    for (; this.entries[this.cursor].type !== 'runtime_exit'; this.cursor++) {
      const entry = this.entries[this.cursor];
      if (entry.type === 'expect_outbound') {
        while (!this.child.lines.length && !this.sdkOutbound.length) {
          assert.ok(Date.now() < deadline, `${this.where()}: timed out waiting for ${JSON.stringify(entry.message)}`);
          await tick();
        }
        const actual = this.nextOutbound();
        assert.deepEqual(actual, this.substitute(entry.message, actual, true), `${this.where()}: outbound frame`);
      } else if (entry.type === 'emit_inbound') {
        const message = this.substitute(entry.message);
        if (message.sdk) sdkInbound(message);
        else this.child.send(message);
      }
      // Let the real adapter consume the frame before the next one.
      await tick();
    }
  }

  /** The adapter wrote nothing the transcript leaves out; the peer exits. */
  exit(): void {
    const leftover = [...this.child.lines.splice(0), ...this.sdkOutbound.splice(0)];
    assert.deepEqual(leftover, [], `${this.where()}: outbound frames the transcript does not expect`);
    const entry = this.entries[this.cursor] as Extract<Entry, { type: 'runtime_exit' }>;
    this.child.stdout.end();
    this.child.emit('exit', entry.code, null);
  }
}

interface Opened {
  session: AgentSession;
  descriptor: RuntimeDescriptor;
  cleanup: () => Promise<void>;
}

const bridge = {
  spawnBranches: async () => [],
  saveContext: () => { throw new Error('unexpected saveContext'); },
  updateContext: () => { throw new Error('unexpected updateContext'); },
};

/** The real session of each runtime on the replay's stdio; the transcript covers its opening frames. */
async function open(t: TestContext, runtime: ScenarioRuntime, replay: Replay, cwd: string, sdk: { inbound: (m: Record<string, any>) => void }): Promise<Opened> {
  const host = createDefaultHost({ dataDir: cwd, logLevel: 'silent' });
  const mcpRegistry = fakeMcpRegistry();
  if (runtime === 'claude') {
    stubClaudeSpawn();
    const binary = require('michi-runtime/internal/adapters/claude/claudeBinary');
    // restoreClaudeSpawn puts the original back.
    binary.spawnClaude = (args: unknown) => { (replay.child as any).spawnArgs = args; return replay.child; };
    try {
      const { session, query } = await newScriptedSession({ cwd, mcpRegistry, bridge, options: claudeTestOptions({ host, spawnEnv: () => ({}) }) });
      query.interrupt = async () => { replay.recordSdk({ sdk: 'interrupt' }); return {}; };
      sdk.inbound = (message) => {
        assert.equal(message.sdk, 'authorize', `unknown SDK frame ${message.sdk}`);
        const { authorize } = (replay.child as any).spawnArgs;
        void authorize(message.toolName, message.input, message.toolUseId, new AbortController().signal)
          .then((result: unknown) => replay.recordSdk({ sdk: 'permission_result', result }));
      };
      return {
        session, descriptor: CLAUDE_RUNTIME_DESCRIPTOR,
        cleanup: async () => { try { await session.dispose(); } finally { restoreClaudeSpawn(); } },
      };
    } catch (error) { restoreClaudeSpawn(); throw error; }
  }
  const sessionOptions = { sessionId: 'matrix-node', cwd, workspaceId: null };
  if (runtime === 'codex') {
    // The runtime, not the session, answers app-server requests (approvals).
    const client = new CodexAppServerClient({ spawnFn: () => replay.child as unknown as ChildProcessWithoutNullStreams, rpcTimeoutMs: 2_000 });
    const codex = new CodexRuntime({ host, bridge, mcpSlots: mcpRegistry }, { client });
    const session = await codex.newSession(sessionOptions);
    return { session, descriptor: codex.descriptor, cleanup: () => codex.shutdown() };
  }
  const processTree = require('michi-runtime/internal/core/processTree');
  t.mock.method(processTree, 'spawnAgentProcess', () => replay.child);
  if (runtime === 'acp-fake') {
    // An installed registry agent: its receipt as the installer writes it,
    // and the command it names on disk (never run: the replay is its stdio).
    const root = fs.mkdtempSync(path.join(path.dirname(cwd), 'michi-scenario-acp-agents-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const receipt: AcpAgentReceipt = {
      receiptVersion: 1, id: 'fake', name: 'Fake Agent', version: '1.0.0', kind: 'binary',
      source: 'https://downloads.example.test/fake-agent', sha256: '0'.repeat(64), command: 'fake-agent', args: ['acp'], env: {},
      installedAt: 1, confirmedHost: 'downloads.example.test', confirmedKind: 'binary',
      initialize: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] },
    };
    fs.mkdirSync(path.join(root, 'fake', '1.0.0'), { recursive: true });
    fs.writeFileSync(path.join(root, 'fake', '1.0.0', 'fake-agent'), '', { mode: 0o755 });
    const agent = createAcpRegistryRuntime({ root, receipt, nodeBin: process.execPath, spawnEnv: () => ({}), host, bridge });
    const session = await agent.newSession(sessionOptions);
    return { session, descriptor: agent.descriptor, cleanup: () => agent.shutdown() };
  }
  // kiro-cli v3 on the replay's stdio. No MCP slots and no title sidecar:
  // the adapter goldens cover those frames.
  const kiro = new AcpAgentRuntime({ host, bridge, engine: 'v3', sidecarTitles: false });
  const session = await kiro.newSession(sessionOptions);
  return { session, descriptor: kiro.descriptor, cleanup: () => kiro.shutdown() };
}

export async function runScenario(t: TestContext, directory: string, runtime: ScenarioRuntime, input: ScenarioInput, cwd: string): Promise<ScenarioResult> {
  const transcript = path.join(directory, `${runtime}_transcript.ndjson`);
  const replay = new Replay(readTranscript(transcript), cwd, transcript);
  const sdk = { inbound: (message: Record<string, any>) => { throw new Error(`${transcript}: SDK frame ${message.sdk} for a runtime without SDK controls`); } };
  // The transcript starts with the opening frames, so it plays while the session opens.
  const playing = replay.play((message) => sdk.inbound(message));
  playing.catch(() => {});
  const opened = await Promise.race([open(t, runtime, replay, cwd, sdk), playing.then(() => { throw new Error(`${transcript}: ended before the session opened`); })]);
  const { session, descriptor } = opened;
  const events: ChatStreamEvent[] = [];
  let cancellation: ReturnType<AgentSession['cancel']> | undefined;
  let acted = false;
  try {
    const turn = (async () => {
      for await (const event of session.send(input.text)) {
        const sse = toChatStreamEvent(event);
        if (sse) events.push(sse);
        if (acted) continue;
        if ((input.action === 'approve' || input.action === 'deny') && event.kind === 'permission_request') {
          acted = true;
          const kind = input.action === 'approve' ? 'allow_once' : 'reject_once';
          const answer = event.options.find((option) => option.kind === kind);
          assert.ok(answer, `${runtime} must offer ${kind}`);
          session.respondToPermission!(event.requestId, answer.optionId);
        } else if (input.action === 'cancel' && event.kind === 'chunk') {
          acted = true;
          cancellation = session.cancel();
        }
      }
    })();
    await Promise.all([turn, playing]);
    if (input.action) assert.ok(acted, `${runtime}: the scenario's ${input.action} never ran`);
    const cancelAck = (await cancellation) ?? undefined;
    replay.exit();
    return { events: normalizeSse(events), descriptor, cancelAck };
  } finally { await opened.cleanup(); }
}

/**
 * The ack a cancel must report, from the descriptor alone: the source and
 * confidence its interruptAck slot declares; only a native-ack topology may
 * report a native source.
 */
export function expectedCancelAck(descriptor: RuntimeDescriptor): Pick<CancelAck, 'acknowledged' | 'source' | 'confidence'> {
  const slot = descriptor.harness.interruptAck;
  const native = descriptor.topology.cancel === 'native-ack' && slot.availability === 'native';
  return { acknowledged: true, source: native ? 'native' : 'inferred', confidence: slot.confidence };
}
