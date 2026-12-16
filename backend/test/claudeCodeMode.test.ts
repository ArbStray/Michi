/**
 * Claude Code's Code Mode (runtime/src/adapters/claude/claudeCodeMode.ts).
 *
 * Probe-backed (2026-12-06, CLI 2.1.337, SDK 0.3.306): the CLI reads the
 * switch only from the flag settings' env block; a session records it in its
 * transcript (`repl-mode`), and the CLI refuses to resume or fork such a
 * session without it, or, on Bedrock, without its `api-request-route` record.
 * The SDK stream shows only the calls a script makes (`toolu_cc_` ids); the
 * script is in the transcript, written before the next model request.
 * The flag settings themselves: claudeSdkTransport.test.ts.
 */
import { afterEach, beforeEach, describe, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { NormalizedEvent } from '../src/services/chatEvents';
import {
  claudeCodeModeEntries, claudeCodeModeScripts, claudeScriptsFromTranscript, claudeTranscriptCodeMode,
} from 'michi-runtime/internal/adapters/claude/claudeCodeMode';
import { forkClaudeHistory } from 'michi-runtime/internal/adapters/claude/claudeSdkHistory';
import { getClaudeJsonlPath, getClaudeProjectsDir } from 'michi-runtime/internal/adapters/claude/claudeProjectsPath';
import { claudeTestOptions } from './helpers/claudeTestOptions';
import { subagentSink } from './helpers/hostSinks';
import { BackgroundSubagentRegistry } from '../src/services/backgroundSubagentRegistry';
import { restoreClaudeSpawn, scriptedChildren, startScriptedTurn, stubClaudeSpawn, until } from './helpers/claudeScriptedChild';
import { runOwner } from './helpers/owners';

const CWD = '/tmp/claude-code-mode-cwd';
const MARKER = { type: 'repl-mode', replMode: true, cloudsOnly: true };
const ROUTE = { type: 'api-request-route', provider: 'bedrock', credential: 'cloud' };

let directory: string;

beforeEach((t) => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-claude-code-mode-'));
  (t as TestContext).mock.method(require('../src/services/agentConfig'), 'resolveClaudeConfigDir', () => path.join(directory, 'claude-profile'));
});

afterEach(() => {
  fs.rmSync(directory, { recursive: true, force: true });
});

function writeTranscript(sessionId: string, entries: object[], cwd = CWD): string {
  const options = claudeTestOptions();
  fs.mkdirSync(getClaudeProjectsDir(options, cwd), { recursive: true });
  const file = getClaudeJsonlPath(options, cwd, sessionId);
  fs.writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  return file;
}

/** A REPL step as the CLI writes it: the script, its result, then each call it made. */
function scriptEntries(messageId: string, replId: string, code: string, callIds: string[]): object[] {
  return [
    { type: 'assistant', uuid: randomUUID(), isSidechain: false, message: { id: messageId, role: 'assistant', content: [{ type: 'tool_use', id: replId, name: 'REPL', input: { code } }] } },
    { type: 'user', uuid: randomUUID(), isSidechain: false, hiddenToolUseIds: [replId], message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: replId, content: '<repl-output>ok</repl-output>' }] } },
    ...callIds.map((id) => ({ type: 'assistant', uuid: randomUUID(), isSidechain: false, isVirtual: true, ranByToolUseId: replId,
      message: { id: `virtual-${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'ls' } }] } })),
  ];
}

describe('the mode a transcript records', () => {
  test('a Code Mode session is read from its marker, any other is not', async () => {
    const id = randomUUID();
    assert.equal(await claudeTranscriptCodeMode(writeTranscript(id, [{ ...MARKER, sessionId: id }, ROUTE])), true);
    const plain = randomUUID();
    assert.equal(await claudeTranscriptCodeMode(writeTranscript(plain, [ROUTE, { type: 'repl-mode', replMode: false }])), false);
    assert.equal(await claudeTranscriptCodeMode(path.join(directory, 'missing.jsonl')), false);
  });

  test('a fork of a Code Mode source starts with its marker and API record, naming the fork', () => {
    const entries = [{ ...MARKER, sessionId: 'source' }, { ...ROUTE, sessionId: 'source' }, { type: 'user', sessionId: 'source' }];
    assert.deepEqual(claudeCodeModeEntries(entries, 'fork'), [{ ...MARKER, sessionId: 'fork' }, { ...ROUTE, sessionId: 'fork' }]);
    assert.deepEqual(claudeCodeModeEntries([{ ...ROUTE, sessionId: 'source' }], 'fork'), [], 'nothing for a source in no mode');
  });

  test('a historical fork of a Code Mode chat keeps the mode, through the real SDK fork', async () => {
    const sourceId = randomUUID();
    const cwd = path.join(directory, 'project');
    fs.mkdirSync(cwd);
    const user = randomUUID();
    const answer = randomUUID();
    writeTranscript(sourceId, [
      { ...MARKER, sessionId: sourceId }, { ...ROUTE, sessionId: sourceId },
      { type: 'user', uuid: user, parentUuid: null, sessionId: sourceId, cwd, isSidechain: false, userType: 'external',
        timestamp: '2026-12-06T00:00:00.000Z', version: '2.1.337', message: { role: 'user', content: 'Count the files' } },
      { type: 'assistant', uuid: answer, parentUuid: user, sessionId: sourceId, cwd, isSidechain: false, userType: 'external',
        timestamp: '2026-12-06T00:00:01.000Z', version: '2.1.337', message: { role: 'assistant', content: [{ type: 'text', text: '21 files' }] } },
    ], cwd);
    const childId = await forkClaudeHistory(claudeTestOptions(), { cwd, sourceNativeSessionId: sourceId, nativeMessageId: answer });
    const child = fs.readFileSync(getClaudeJsonlPath(claudeTestOptions(), cwd, childId), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(child.slice(0, 2), [{ ...MARKER, sessionId: childId }, { ...ROUTE, sessionId: childId }]);
    assert.equal(await claudeTranscriptCodeMode(getClaudeJsonlPath(claudeTestOptions(), cwd, childId)), true);
  });
});

describe('the scripts behind a step', () => {
  test('found by the calls they made, else by the message that ran them', () => {
    const lines = scriptEntries('msg-1', 'repl-1', 'await $`ls`', ['toolu_cc_a', 'toolu_cc_b']).map((entry) => JSON.stringify(entry));
    assert.deepEqual(claudeScriptsFromTranscript(lines, 'msg-other', new Set(['toolu_cc_b'])), ['await $`ls`']);
    assert.deepEqual(claudeScriptsFromTranscript(lines, 'msg-1', new Set(['toolu_cc_unknown'])), ['await $`ls`']);
    assert.deepEqual(claudeScriptsFromTranscript(lines, 'msg-2', new Set(['toolu_cc_unknown'])), [], 'not written yet');
  });

  function stream(event: Record<string, unknown>, parent: string | null = null) {
    return { type: 'stream_event', parent_tool_use_id: parent, event };
  }

  test('a row opens before the script\'s first call and gets its code at the next model request', () => {
    const id = randomUUID();
    const file = writeTranscript(id, [{ ...MARKER, sessionId: id }]);
    const events: NormalizedEvent[] = [];
    const scripts = claudeCodeModeScripts(() => file, (event) => events.push(event));
    scripts.observe(stream({ type: 'message_start', message: { id: 'msg-1' } }));
    scripts.observe(stream({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_cc_a', name: 'Bash', input: {} } }));
    scripts.observe(stream({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_cc_b', name: 'Bash', input: {} } }));
    // The row's first event names it; ToolCallEvents opens every call pending, with its ACP kind.
    assert.deepEqual(events, [{ kind: 'tool_call', toolCallId: 'msg-1:script', title: 'REPL', status: 'pending', kindType: 'other', detail: '', toolName: 'REPL' }]);
    const code = 'const [a, b] = await Promise.all([$`ls`.text(), $`pwd`.text()]);\n({ a, b })';
    fs.appendFileSync(file, scriptEntries('msg-1', 'repl-1', code, ['toolu_cc_a', 'toolu_cc_b']).map((entry) => JSON.stringify(entry)).join('\n') + '\n');
    scripts.observe(stream({ type: 'message_start', message: { id: 'msg-2' } }));
    assert.equal(events.length, 2);
    // An update's title is "" when the row already shows it: every consumer keeps the title it has.
    assert.deepEqual(events[1], {
      kind: 'tool_call_update', toolCallId: 'msg-1:script', title: '', status: 'completed', toolName: 'REPL',
      inputJson: JSON.stringify({ code }),
    });
  });

  test('a row whose script never reached the transcript still ends with the turn', () => {
    const events: NormalizedEvent[] = [];
    const scripts = claudeCodeModeScripts(() => null, (event) => events.push(event));
    scripts.observe(stream({ type: 'message_start', message: { id: 'msg-1' } }));
    scripts.observe(stream({ type: 'content_block_start', content_block: { type: 'tool_use', id: 'toolu_cc_a', name: 'Bash' } }));
    scripts.observe(stream({ type: 'message_start', message: { id: 'msg-2' } }));
    assert.equal(events.length, 1, 'kept open while the transcript may still come');
    scripts.observe({ type: 'result', subtype: 'success' });
    assert.equal((events[0] as { title?: string }).title, 'REPL', 'the row opened with its title');
    assert.deepEqual(events[1], { kind: 'tool_call_update', toolCallId: 'msg-1:script', title: '', status: 'completed', toolName: 'REPL' });
  });

  test('ordinary calls and a subagent\'s frames open no row', () => {
    const events: NormalizedEvent[] = [];
    const scripts = claudeCodeModeScripts(() => null, (event) => events.push(event));
    scripts.observe(stream({ type: 'message_start', message: { id: 'msg-1' } }));
    scripts.observe(stream({ type: 'content_block_start', content_block: { type: 'tool_use', id: 'toolu_bdrk_1', name: 'Bash' } }));
    scripts.observe(stream({ type: 'content_block_start', content_block: { type: 'tool_use', id: 'toolu_cc_a', name: 'Bash' } }, 'task-1'));
    scripts.observe({ type: 'result', subtype: 'success' });
    assert.deepEqual(events, []);
  });
});

describe('the mode a session spawns with', () => {
  let codeModeOn = false;
  beforeEach(() => { stubClaudeSpawn(); codeModeOn = false; });
  afterEach(() => restoreClaudeSpawn());

  function session(overrides: Record<string, unknown> = {}) {
    delete require.cache[require.resolve('michi-runtime/internal/adapters/claude/ClaudeSession')];
    const { ClaudeSession } = require('michi-runtime/internal/adapters/claude/ClaudeSession');
    return new ClaudeSession('node-code-mode', {
      nodeId: 'node-code-mode', cwd: CWD, workspaceId: null,
      mcpRegistry: {
        create: () => ({ slotId: 'slot-1', workspaceId: null }),
        dispose: async () => {},
        endpoint: (slotId: string) => ({ type: 'http' as const, url: `http://127.0.0.1:3000/api/mcp/${slotId}`, headers: [] }),
      } as any,
      bridge: { spawnBranches: async () => [], saveContext: () => null, updateContext: () => null } as any,
      options: claudeTestOptions({ chatCodeMode: () => codeModeOn }),
      backgroundSubagents: subagentSink(new BackgroundSubagentRegistry({ resolveWorkspace: () => 'ws-test' })),
      ...overrides,
    });
  }

  test('a new chat takes the setting', async () => {
    codeModeOn = true;
    await session().spawnFresh();
    assert.equal((scriptedChildren.at(-1) as any).spawnArgs.codeMode, true);
    codeModeOn = false;
    await session().spawnFresh();
    assert.equal((scriptedChildren.at(-1) as any).spawnArgs.codeMode, false);
  });

  test('a resumed Code Mode chat keeps Code Mode with the setting off', async () => {
    const id = randomUUID();
    writeTranscript(id, [{ ...MARKER, sessionId: id }, ROUTE]);
    await session().spawnResume(id);
    assert.equal((scriptedChildren.at(-1) as any).spawnArgs.codeMode, true);
    assert.equal((scriptedChildren.at(-1) as any).spawnArgs.resumeSessionId, id);
  });

  test('a fork of a Code Mode chat keeps Code Mode too', async () => {
    const id = randomUUID();
    writeTranscript(id, [{ ...MARKER, sessionId: id }, ROUTE]);
    await session().spawnFresh(id);
    assert.equal((scriptedChildren.at(-1) as any).spawnArgs.forkSession, true);
    assert.equal((scriptedChildren.at(-1) as any).spawnArgs.codeMode, true);
  });

  test('a chat started without it stays without it after the setting is turned on', async () => {
    codeModeOn = true;
    const id = randomUUID();
    writeTranscript(id, [ROUTE]);
    await session().spawnResume(id);
    assert.equal((scriptedChildren.at(-1) as any).spawnArgs.codeMode, false);
  });

  test('an Agent Run takes no setting, only what its transcript records', async () => {
    codeModeOn = true;
    const run = session({ owner: runOwner('run-1', 'attempt-1') });
    await run.spawnFresh();
    assert.equal((scriptedChildren.at(-1) as any).spawnArgs.codeMode, undefined);
  });

  test('a turn shows the script row before the calls it made, with its code', async () => {
    const chat = session();
    await chat.spawnFresh();
    const child = scriptedChildren.at(-1)!;
    const turn = startScriptedTurn(chat, 'count files');
    await until(() => child.lines.some((line) => line.type === 'user'), 'the prompt');
    child.init();
    const file = writeTranscript('ext-steer-1', [{ ...MARKER, sessionId: 'ext-steer-1' }]);
    child.send({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start', message: { id: 'msg-1', model: 'claude-sonnet-5-5' } } });
    child.send({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_cc_a', name: 'Bash', input: {} } } });
    child.send({ type: 'assistant', parent_tool_use_id: null, message: { id: 'msg-1', model: 'claude-sonnet-5-5', content: [{ type: 'tool_use', id: 'toolu_cc_a', name: 'Bash', input: { command: 'ls src | wc -l' } }] } });
    child.send({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_cc_a', content: '21' }] } });
    await until(() => turn.events.some((event) => event.kind === 'tool_call_update' && event.toolCallId === 'toolu_cc_a' && event.status === 'completed'), 'the call\'s result');
    fs.appendFileSync(file, scriptEntries('msg-1', 'repl-1', 'await $`ls src | wc -l`', ['toolu_cc_a']).map((entry) => JSON.stringify(entry)).join('\n') + '\n');
    child.send({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start', message: { id: 'msg-2', model: 'claude-sonnet-5-5' } } });
    child.chunk('21 files.');
    child.result();
    await turn.done;
    const tools = turn.events.filter((event): event is Extract<NormalizedEvent, { kind: 'tool_call' | 'tool_call_update' }> =>
      event.kind === 'tool_call' || event.kind === 'tool_call_update');
    assert.deepEqual(tools.filter((event) => event.kind === 'tool_call').map((event) => event.toolCallId), ['msg-1:script', 'toolu_cc_a']);
    const script = tools.find((event) => event.toolCallId === 'msg-1:script' && event.kind === 'tool_call_update');
    assert.equal(script?.inputJson, JSON.stringify({ code: 'await $`ls src | wc -l`' }));
    assert.ok(tools.indexOf(script!) < turn.events.length, 'before the turn ends');
    assert.equal(turn.events.at(-1)?.kind, 'turn_end');
  });
});
