// Must stay first: agentConfig would otherwise read and write ~/.michi/config.json.
import './isolatedConfigDir';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expectedCancelAck, readTranscript, runScenario, scenarioRuntimes, type ScenarioInput, type ScenarioRuntime } from './helpers/runtimeScenario';
import { runPiScenario } from './helpers/piScenario';

// The same user scenario against every runtime's real adapter, through
// Michi's SSE mapping. See helpers/runtimeScenario.ts for the transcript
// format. Each `<runtime>_expected.json` is the normalised SSE sequence the
// replay produced; regenerate (only for an intended change) with
// MICHI_WRITE_RUNTIME_SCENARIO_GOLDEN=1
// MICHI_GOLDEN_WRITE_CONFIRM=1 and review the diff.

const ROOT = path.join(__dirname, 'fixtures', 'runtimeScenarios');
const scenarios = fs.readdirSync(ROOT, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();

test('runtime scenario matrix has its scenarios', () => {
  assert.deepEqual(scenarios, ['cancel-mid-turn', 'permission-approved', 'permission-declined', 'simple-text']);
});

type SseEvent = { event: string; data: Record<string, unknown> };
/** Each scenario's normalised events per runtime, kept by the tests below for the cross-runtime ones after them. */
const produced = new Map<string, Map<ScenarioRuntime, SseEvent[]>>();

/** One field of the first `event` of each runtime's run, by runtime. */
function across(name: string, event: string, read: (data: Record<string, unknown>, events: SseEvent[]) => unknown): Record<string, unknown> {
  const runs = produced.get(name);
  assert.equal(runs?.size, scenarioRuntimes.length, `${name}: every runtime ran`);
  return Object.fromEntries(scenarioRuntimes.map((runtime) => {
    const events = runs!.get(runtime)!;
    const found = events.find((candidate) => candidate.event === event);
    return [runtime, found ? read(found.data, events) : `(no ${event})`];
  }));
}

/** The same value on every runtime: the first runtime's, for each. */
function assertSameAcross(values: Record<string, unknown>, message: string): void {
  const first = values[scenarioRuntimes[0]];
  assert.deepEqual(values, Object.fromEntries(scenarioRuntimes.map((runtime) => [runtime, first])), message);
}

for (const name of scenarios) {
  const directory = path.join(ROOT, name);
  const input = (require(path.join(directory, 'input')) as { default: ScenarioInput }).default;
  for (const runtime of scenarioRuntimes) {
    test(`runtime scenario ${name} × ${runtime}`, { timeout: 10_000 }, async (t) => {
      // realpath: macOS's /var -> /private/var must match what the adapters send.
      const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'michi-scenario-')));
      t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
      const result = await runScenario(t, directory, runtime, input, cwd);
      if (!produced.has(name)) produced.set(name, new Map());
      produced.get(name)!.set(runtime, result.events as SseEvent[]);
      const file = path.join(directory, `${runtime}_expected.json`);
      const text = `${JSON.stringify(result.events, null, 2)}\n`;
      if (process.env.MICHI_WRITE_RUNTIME_SCENARIO_GOLDEN === '1') fs.writeFileSync(file, text);
      assert.ok(fs.existsSync(file), `Missing expected output: ${file}`);
      assert.equal(text, fs.readFileSync(file, 'utf8'), `${name}/${runtime}_expected.json`);
      // Cross-runtime rules, read from the descriptor rather than the runtime's name.
      const kinds = (result.events as Array<{ event: string }>).map((event) => event.event);
      assert.equal(kinds.at(-1), 'done', 'a turn ends with exactly one done, last');
      assert.equal(kinds.filter((kind) => kind === 'done').length, 1);
      if (result.descriptor.harness.usage.availability === 'invisible') {
        assert.ok(!kinds.includes('usage_summary'), 'a runtime without usage reports none');
      }
      if (input.action === 'cancel') {
        assert.deepEqual(
          { acknowledged: result.cancelAck?.acknowledged, source: result.cancelAck?.source, confidence: result.cancelAck?.confidence },
          expectedCancelAck(result.descriptor),
          'the cancel ack matches what the runtime descriptor declares',
        );
      }
    });
  }

  // Across runtimes, after each runtime's run of this scenario (top-level tests run in order).
  test(`runtime scenario ${name}: a turn ends with the same stopReason on every runtime`, () => {
    assertSameAcross(across(name, 'done', (data) => data.stopReason), 'done.stopReason');
  });
  if (input.action === 'approve' || input.action === 'deny') {
    test(`runtime scenario ${name}: the approval reads the same on every runtime and names the call it gates`, () => {
      // Ids are normalised in order of first appearance: the gated call's id is the tool_call's.
      assertSameAcross(across(name, 'permission_request', (data, events) =>
        data.toolCallId !== undefined && data.toolCallId === events.find((event) => event.event === 'tool_call')?.data.toolCallId),
      'permission_request.toolCallId is the gated tool_call\'s');
      assertSameAcross(across(name, 'permission_request', (data) => data.title), 'permission_request.title');
      assertSameAcross(across(name, 'permission_request', (data) => data.detail), 'permission_request.detail');
      // The call a Bot's approval review judges: the tool's input only, never a runtime's envelope.
      assertSameAcross(across(name, 'permission_request', (data) => {
        const call = data.call as { toolName?: string; input?: unknown } | undefined;
        return { toolName: call?.toolName, input: call?.input };
      }), 'permission_request.call');
      // The frontend reads options by kind; native option ids may differ.
      assertSameAcross(across(name, 'permission_request', (data) => (data.options as Array<{ kind: string; disabled?: boolean }>)
        .map((option) => `${option.kind}${option.disabled ? '(disabled)' : ''}`).sort()), 'permission_request option kinds');
    });
  }
}

// The same shell call reads the same on every runtime (runtime/src/core/toolCallEvents.ts):
// an ACP kind, a call that opens pending, the tool's input only, and an
// update that leaves an unchanged title as it is ("").
test('runtime scenario permission-approved: the tool call has one shape on every runtime', { timeout: 20_000 }, async (t) => {
  const directory = path.join(ROOT, 'permission-approved');
  const input = (require(path.join(directory, 'input')) as { default: ScenarioInput }).default;
  const shapes: Record<string, unknown> = {};
  for (const runtime of scenarioRuntimes) {
    const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'michi-scenario-')));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const events = (await runScenario(t, directory, runtime, input, cwd)).events as Array<{ event: string; data: Record<string, unknown> }>;
    const call = events.find((event) => event.event === 'tool_call')?.data;
    const updates = events.filter((event) => event.event === 'tool_call_update').map((event) => event.data);
    shapes[runtime] = {
      kind: call?.kind,
      status: call?.status,
      inputJson: call?.inputJson,
      updates: updates.map((update) => ({ title: update.title, kind: update.kind, status: update.status })),
    };
  }
  const expected = {
    kind: 'execute',
    status: 'pending',
    inputJson: '{"command":"echo hello"}',
    updates: [{ title: '', kind: undefined, status: 'completed' }],
  };
  assert.deepEqual(shapes, Object.fromEntries(scenarioRuntimes.map((runtime) => [runtime, expected])));
});

/** What an approval scenario's run says, compared across runtimes: the approval, the call and how it ended, the turn's end. */
function approvalRun(events: SseEvent[]): Record<string, unknown> {
  const call = events.find((event) => event.event === 'tool_call')?.data;
  const request = events.find((event) => event.event === 'permission_request')?.data;
  return {
    gatesTheCall: request?.toolCallId !== undefined && request?.toolCallId === call?.toolCallId,
    title: request?.title,
    detail: request?.detail,
    optionKinds: (request?.options as Array<{ kind: string; disabled?: boolean }> | undefined)
      ?.map((option) => `${option.kind}${option.disabled ? '(disabled)' : ''}`).sort(),
    call: { kind: call?.kind, status: call?.status, inputJson: call?.inputJson },
    updates: events.filter((event) => event.event === 'tool_call_update')
      .map(({ data }) => ({ title: data.title, kind: data.kind, status: data.status })),
    stopReason: events.find((event) => event.event === 'done')?.data.stopReason,
  };
}

const APPROVAL = {
  gatesTheCall: true,
  title: 'Approve bash?',
  detail: 'Command: echo hello',
  optionKinds: ['allow_always', 'allow_once', 'allow_session', 'reject_once'],
  call: { kind: 'execute', status: 'pending', inputJson: '{"command":"echo hello"}' },
  stopReason: 'end_turn',
};
/** How the gated call ends, by scenario: run, or declined (not failed) on every runtime (ToolCallEvents). */
const APPROVAL_RUNS: Record<string, Record<string, unknown>> = {
  'permission-approved': { ...APPROVAL, updates: [{ title: '', kind: undefined, status: 'completed' }] },
  'permission-declined': { ...APPROVAL, updates: [{ title: '', kind: undefined, status: 'declined' }] },
};

// Pi has no wire to replay: pi_transcript.ndjson scripts its in-process
// agent loop (helpers/piScenario.ts). Its run must read as the others'.
for (const [name, expected] of Object.entries(APPROVAL_RUNS)) {
  test(`runtime scenario ${name}: the approval and how the call ends read the same on every runtime, Pi included`, { timeout: 10_000 }, async (t) => {
    const directory = path.join(ROOT, name);
    const input = (require(path.join(directory, 'input')) as { default: ScenarioInput }).default;
    const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'michi-scenario-')));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const runs: Record<string, unknown> = { pi: approvalRun(await runPiScenario(t, directory, input, cwd) as SseEvent[]) };
    for (const runtime of scenarioRuntimes) {
      const events = produced.get(name)?.get(runtime);
      assert.ok(events, `${name} × ${runtime} ran first`);
      runs[runtime] = approvalRun(events);
    }
    assert.deepEqual(runs, Object.fromEntries(['pi', ...scenarioRuntimes].map((runtime) => [runtime, expected])));
  });
}

test('runtime scenario matrix fails on a missing runtime transcript', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-scenario-missing-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  assert.throws(() => readTranscript(path.join(directory, 'claude_transcript.ndjson')), /Missing runtime transcript/);
  await assert.rejects(runScenario(t, directory, 'codex', { text: 'x' }, directory), /Missing runtime transcript/);
});
