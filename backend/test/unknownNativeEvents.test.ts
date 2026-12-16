import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultHost } from 'michi-runtime';
import { createCodexTranslator } from 'michi-runtime/internal/adapters/codex/codexEventTranslator';
import { createTranslator } from 'michi-runtime/internal/adapters/claude/claudeEventTranslator';
import { AcpAgentSession } from 'michi-runtime/internal/adapters/kiro/AcpAgentSession';
import type { AcpAgentRuntime } from 'michi-runtime/internal/adapters/kiro/AcpAgentRuntime';
import { reportUnknownNativeEvent, unknownNativeEventCounts } from 'michi-runtime/internal/core/unknownNativeEvents';
import { mapAgentEvent, type MapperContext } from '../src/agents/pi/eventMapper';
import { items, notifications } from './contracts/codex/dispositions';

// Counts are process-wide: every test uses kinds of its own.

function recordingHost() {
  const warnings: unknown[] = [];
  const host = createDefaultHost({ ports: { observability: {
    log: (level, scope, message, data) => warnings.push({ level, scope, message, data }),
  } } });
  return { host, warnings };
}

function assertReport(warnings: unknown[], runtimeId: string, nativeKind: string, payloadKeys: string[], count = 2) {
  assert.deepEqual(warnings, [{
    level: 'warn', scope: 'runtime', message: 'Unhandled native event',
    data: { runtimeId, nativeKind, payloadKeys },
  }]);
  assert.deepEqual(unknownNativeEventCounts().find(row => row.runtimeId === runtimeId && row.nativeKind === nativeKind),
    { runtimeId, nativeKind, count });
}

const ignored = (groups: typeof notifications) => groups.filter(g => g.disposition === 'ignored').flatMap(g => g.names);

test('Codex unknown native kinds warn once across translators and turns; known and ignored methods stay quiet', () => {
  const { host, warnings } = recordingHost();
  const emitted: unknown[] = [];
  const make = () => createCodexTranslator(event => emitted.push(event), { observability: host.observability });
  const translator = make();
  translator.feed('turn/started', {});
  translator.feed('item/agentMessage/delta', { delta: 'known text' });
  // Every notification and item the Codex contract review marks as ignored.
  for (const method of ignored(notifications)) translator.feed(method, {});
  for (const type of ignored(items)) {
    translator.feed('item/started', { item: { type, id: 'i' } });
    translator.feed('item/completed', { item: { type, id: 'i' } });
  }
  translator.feed('item/started', { item: { type: 'plan', id: 'p' } });
  translator.feed('item/completed', { item: { type: 'commandExecution', id: 'c' } });
  assert.deepEqual(warnings, []);
  emitted.length = 0;
  translator.feed('future/codex-event', { privateText: 'secret', nested: { value: 'secret' } });
  translator.startTurn();
  make().feed('future/codex-event', { other: 'secret' });
  assertReport(warnings, 'codex', 'future/codex-event', ['nested', 'privateText']);
  translator.feed('item/completed', { item: { type: 'futureItem', id: 'f', text: 'secret' } });
  assert.deepEqual((warnings[1] as { data: unknown }).data, { runtimeId: 'codex', nativeKind: 'item/completed:futureItem', payloadKeys: ['id', 'text', 'type'] });
  assert.deepEqual(emitted, []);
});

test('Claude unknown native kinds warn once across translators; known and ignored envelopes stay quiet', () => {
  const { host, warnings } = recordingHost();
  const emitted: unknown[] = [];
  const make = () => createTranslator(event => emitted.push(event), { observability: host.observability });
  const translator = make();
  translator.feed({ type: 'system', subtype: 'init' });
  translator.feed({ type: 'system', subtype: 'status' });
  translator.feed({ type: 'keep_alive' });
  translator.feed({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'known' } } });
  translator.feed({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{' } } });
  translator.feed({ type: 'stream_event', event: { type: 'ping' } });
  translator.feed({ type: 'stream_event', event: { type: 'content_block_stop' } });
  translator.feed({ type: 'result', subtype: 'success', result: 'done' });
  assert.deepEqual(warnings, []);
  emitted.length = 0;
  translator.feed({ type: 'future-claude-event', privateText: 'secret' });
  translator.startTurn();
  make().feed({ type: 'future-claude-event', privateText: 'secret' });
  assertReport(warnings, 'claude', 'future-claude-event', ['privateText', 'type']);
  assert.deepEqual(emitted, []);
  // A subagent's frames are checked too, before they are routed to its roster.
  translator.feed({ type: 'system', subtype: 'future_subtype', parent_tool_use_id: 'toolu_1' });
  assert.deepEqual((warnings[1] as { data: unknown }).data, { runtimeId: 'claude', nativeKind: 'system:future_subtype', payloadKeys: ['parent_tool_use_id', 'subtype', 'type'] });
});

test('ACP unknown native kinds warn once per runtime across sessions; known and ignored updates stay quiet', async () => {
  for (const runtimeId of ['kiro', 'crew', 'agy']) {
    const { host, warnings } = recordingHost();
    async function* updates() {
      yield { sessionUpdate: '__heartbeat__', idleMs: 0 };
      yield { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'known' } };
      yield { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'echo' } };
      yield { sessionUpdate: 'current_mode_update', currentModeId: 'default' };
      yield { sessionUpdate: 'config_option_update', configOptions: [] };
      yield { sessionUpdate: 'available_commands_update', availableCommands: [] };
      // A known kind whose payload is not usable is still a known kind.
      yield { sessionUpdate: 'warning', message: 42 };
    }
    const runtime = { host, getClient: () => undefined, getCurrentMode: () => null, getCurrentModel: () => null } as unknown as AcpAgentRuntime;
    const make = () => new AcpAgentSession('node', 'native', runtime, '/tmp', { runtimeId });
    const known: unknown[] = [];
    for await (const event of make().agentTurnEvents(updates())) known.push(event);
    assert.deepEqual(warnings, []);
    async function* unknown() {
      yield { sessionUpdate: 'future-acp-update', privateText: 'secret' };
    }
    const emitted: unknown[] = [];
    for (let i = 0; i < 2; i++) {
      for await (const event of make().agentTurnEvents(unknown())) emitted.push(event);
    }
    assertReport(warnings, runtimeId, 'future-acp-update', ['privateText', 'sessionUpdate']);
    assert.deepEqual(emitted, []);
  }
});

test('Pi unknown native kinds warn once across mapper contexts; known and ignored events stay quiet', () => {
  const { host, warnings } = recordingHost();
  const context = (): MapperContext => ({
    cumulative: { inputTokens: 0, outputTokens: 0 }, runStartMs: 0, observability: host.observability,
  });
  for (const event of [
    { type: 'turn_start' }, { type: 'agent_start' }, { type: 'message_start' },
    ...['start', 'text_start', 'text_end', 'thinking_start', 'thinking_end', 'toolcall_start', 'toolcall_delta', 'toolcall_end', 'done', 'error']
      .map(type => ({ type: 'message_update', assistantMessageEvent: { type } })),
    { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'known' } },
  ]) Array.from(mapAgentEvent(event, context()));
  assert.deepEqual(warnings, []);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(Array.from(mapAgentEvent({ type: 'future-pi-event', privateText: 'secret' }, context())), []);
  }
  assertReport(warnings, 'pi', 'future-pi-event', ['privateText', 'type']);
  Array.from(mapAgentEvent({ type: 'message_update', assistantMessageEvent: { type: 'future_delta', delta: 'secret' } }, context()));
  assert.deepEqual((warnings[1] as { data: unknown }).data, { runtimeId: 'pi', nativeKind: 'message_update:future_delta', payloadKeys: ['delta', 'type'] });
});

test('a report without an observability port is counted, and the first one with a port is logged', () => {
  const { host, warnings } = recordingHost();
  reportUnknownNativeEvent('test-runtime', 'portless-kind', { a: 1 }, undefined);
  reportUnknownNativeEvent('test-runtime', 'portless-kind', { b: 1 }, host.observability);
  reportUnknownNativeEvent('test-runtime', 'portless-kind', { c: 1 }, host.observability);
  assert.deepEqual(warnings, [{
    level: 'warn', scope: 'runtime', message: 'Unhandled native event',
    data: { runtimeId: 'test-runtime', nativeKind: 'portless-kind', payloadKeys: ['b'] },
  }]);
  assert.deepEqual(unknownNativeEventCounts().find(row => row.nativeKind === 'portless-kind')?.count, 3);
});
