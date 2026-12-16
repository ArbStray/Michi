/**
 * Tests for codexEventTranslator.ts
 *
 * Uses fixture-style: feed concrete wire notification sequences and assert
 * emitted NormalizedEvents. Uses node:test (NOT vitest).
 */

import './contracts/codex/isolation';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createCodexTranslator } from 'michi-runtime/internal/adapters/codex/codexEventTranslator';
import type { NormalizedEvent } from '../src/services/chatEvents';
import { activeWire, threadId, turnId, turnNotification } from './contracts/codex/wire';

// ── helpers ─────────────────────────────────────────────────────────────────

function makeTranslator(): {
  emitted: NormalizedEvent[];
  feed: (method: string, params?: Record<string, unknown>) => void;
  startTurn: () => void;
} {
  const emitted: NormalizedEvent[] = [];
  const { feed, startTurn } = createCodexTranslator((ev) => emitted.push(ev));
  return {
    emitted,
    feed: (method, params = {}) => feed(method, params),
    startTurn,
  };
}

// Convenience type aliases to avoid TypeScript union narrowing complaints
type AnyEv = Record<string, unknown>;

describe('codexEventTranslator', () => {
  test('only the active parent turn emits diff snapshots, including an empty diff', async (t) => {
    const wire = await activeWire(t, true);
    const childId = 'child-thread';
    wire.send({ method: 'thread/started', params: { thread: { id: childId, parentThreadId: threadId } } });
    const diff = '@@ -1 +1 @@\n-old\n+new\n';
    for (const params of [
      { threadId, turnId, diff },
      { threadId: childId, turnId: 'child-turn', diff: 'child diff' },
      { threadId, turnId: 'other-turn', diff: 'other diff' },
      { threadId, turnId, diff: '' },
    ]) {
      wire.send({ method: 'turn/diff/updated', params }, 'ServerNotification');
    }
    wire.send(turnNotification('completed'), 'ServerNotification');
    await wire.drain;
    assert.ok(wire.events.some(e => e.kind === 'subagent_list_update' && e.subagents.some(s => s.sessionId === childId)));
    assert.deepEqual(wire.events.filter(e => e.kind === 'turn_diff'), [
      { kind: 'turn_diff', diff },
      { kind: 'turn_diff', diff: '' },
    ]);
  });

  test('a provider retry ends on resumed output or terminal failure', () => {
    for (const failed of [false, true]) {
      const { emitted, feed } = makeTranslator();
      feed('error', { error: { message: 'busy' }, willRetry: true });
      if (!failed) feed('item/agentMessage/delta', { delta: 'hello' });
      feed('turn/completed', { turn: { status: failed ? 'failed' : 'completed' } });
      assert.deepEqual(emitted.map(e => e.kind), failed
        ? ['retry_start', 'retry_end', 'usage_summary', 'runtime_error', 'turn_end']
        : ['retry_start', 'retry_end', 'chunk', 'usage_summary', 'turn_end']);
    }
  });
  test('classifies provider failures only when the turn fails, retaining notification metadata', () => {
    for (const [error, code] of [
      [{ message: 'opaque', codexErrorInfo: 'serverOverloaded' }, 'provider_overloaded'],
      [{ message: 'unexpected status 403 Forbidden: private detail' }, 'provider_forbidden'],
    ] as const) {
      const { emitted, feed } = makeTranslator();
      feed('error', { error, willRetry: true });
      assert.equal(emitted.some((event) => event.kind === 'runtime_error'), false);
      feed('turn/completed', { turn: { status: 'failed' } });
      const failure = emitted.find((event) => event.kind === 'runtime_error');
      assert.equal(failure?.kind === 'runtime_error' ? failure.code : undefined, code);
    }
  });
  // ── Text deltas: agent messages and paragraph breaks ────────────────────

  test('deltas of one agent message stream as they come, with nothing added', () => {
    const { emitted, feed } = makeTranslator();

    feed('item/agentMessage/delta', { itemId: 'msg-1', delta: 'Hello' });
    feed('item/agentMessage/delta', { itemId: 'msg-1', delta: ' world.' });

    assert.deepEqual(emitted, [
      { kind: 'chunk', text: 'Hello' },
      { kind: 'chunk', text: ' world.' },
    ]);
  });

  test('a second agent message in the turn starts a new paragraph', () => {
    const { emitted, feed } = makeTranslator();

    // Codex sends a commentary message, then the answer, as separate items.
    feed('item/agentMessage/delta', { itemId: 'msg-1', delta: 'I’ll check whether a shell tool is available.' });
    feed('item/agentMessage/delta', { itemId: 'msg-2', delta: 'I can’t run' });
    feed('item/agentMessage/delta', { itemId: 'msg-2', delta: ' `ls ~`.' });

    const text = emitted.map((ev) => (ev.kind === 'chunk' ? ev.text : '')).join('');
    assert.equal(text, 'I’ll check whether a shell tool is available.\n\nI can’t run `ls ~`.');
  });

  test('a tool call between agent messages still separates their text', () => {
    const { emitted, feed } = makeTranslator();

    feed('item/agentMessage/delta', { itemId: 'msg-1', delta: 'I’ll look it up.' });
    feed('item/started', { item: { id: 'tool-1', type: 'mcpToolCall', server: 'michi', tool: 'read_node' } });
    feed('item/completed', { item: { id: 'tool-1', type: 'mcpToolCall', server: 'michi', tool: 'read_node', status: 'completed' } });
    feed('item/agentMessage/delta', { itemId: 'msg-2', delta: '- Project: michi-app' });

    const text = emitted.map((ev) => (ev.kind === 'chunk' ? ev.text : '')).join('');
    assert.equal(text, 'I’ll look it up.\n\n- Project: michi-app');
  });

  test("another MCP server's call names its server in the title; Michi's own stays bare", () => {
    const { emitted, feed } = makeTranslator();
    feed('item/started', { item: { id: 'host', type: 'mcpToolCall', server: '__michi_internal__', tool: 'read_node' } });
    feed('item/started', { item: { id: 'notion', type: 'mcpToolCall', server: 'notion', tool: 'set_title' } });
    feed('item/completed', { item: { id: 'notion', type: 'mcpToolCall', server: 'notion', tool: 'set_title', status: 'completed' } });
    assert.deepEqual(emitted.filter((ev) => ev.kind === 'tool_call' || ev.kind === 'tool_call_update').map((ev) => (ev as AnyEv).title),
      // The update keeps the title it opened with: "" (core/toolCallEvents.ts).
      ['read_node', 'mcp__notion__set_title', '']);
  });

  test('an MCP result image reaches the chip as a placeholder; the item is untouched', () => {
    const { emitted, feed } = makeTranslator();
    const data = Buffer.concat([Buffer.from([255, 216, 255, 224]), Buffer.alloc(20_000, 3)]).toString('base64');
    const item = { id: 'tool-img', type: 'mcpToolCall', server: 'shots', tool: 'capture', status: 'completed',
      result: { content: [{ type: 'image', data, mimeType: 'image/jpeg' }] } };
    const before = structuredClone(item);
    feed('item/completed', { item });
    assert.deepEqual(item, before);
    const update = emitted.find((ev) => ev.kind === 'tool_call_update') as AnyEv;
    assert.deepEqual(JSON.parse(update.output as string), { content: [{ type: 'image', data: '[image image/jpeg 20 KB omitted]', mimeType: 'image/jpeg' }] });
  });

  test('a new turn does not start with a paragraph break', () => {
    const { emitted, feed, startTurn } = makeTranslator();

    feed('item/agentMessage/delta', { itemId: 'msg-1', delta: 'First turn.' });
    startTurn();
    emitted.length = 0;
    feed('item/agentMessage/delta', { itemId: 'msg-2', delta: 'Second turn.' });

    assert.deepEqual(emitted, [{ kind: 'chunk', text: 'Second turn.' }]);
  });

  test('separates summary parts when a new reasoning item resets summaryIndex', () => {
    const { emitted, feed } = makeTranslator();

    feed('item/reasoning/summaryPartAdded', {
      itemId: 'reasoning-1',
      summaryIndex: 0,
    });
    feed('item/reasoning/summaryTextDelta', {
      itemId: 'reasoning-1',
      summaryIndex: 0,
      delta: 'Filtering tools by specific criteria',
    });
    feed('item/reasoning/summaryPartAdded', {
      itemId: 'reasoning-2',
      summaryIndex: 0,
    });
    feed('item/reasoning/summaryTextDelta', {
      itemId: 'reasoning-2',
      summaryIndex: 0,
      delta: 'Testing page access with curl',
    });

    assert.deepEqual(emitted, [
      { kind: 'thought', text: 'Filtering tools by specific criteria' },
      { kind: 'thought', text: '\n' },
      { kind: 'thought', text: 'Testing page access with curl' },
    ]);
  });

  test('item/started with SKILL.md commandExecution title uses skill directory', () => {
    const { emitted, feed } = makeTranslator();

    feed('item/started', {
      item: {
        id: 'item-skill',
        type: 'commandExecution',
        command: 'head -n 5 /Users/me/.codex/skills/using-superpowers/SKILL.md',
        commandActions: [
          {
            type: 'read',
            command: 'head -n 5 /Users/me/.codex/skills/using-superpowers/SKILL.md',
            name: 'SKILL.md',
            path: '/Users/me/.codex/skills/using-superpowers/SKILL.md',
          },
        ],
      },
    });

    assert.equal(emitted.length, 1);
    const ev = emitted[0] as unknown as AnyEv;
    assert.equal(ev['title'], 'Read using-superpowers');
    assert.equal(ev['kindType'], 'read');
  });

  test('item/started with fileChange type emits tool_call', () => {
    const { emitted, feed } = makeTranslator();

    feed('item/started', {
      item: { id: 'item-002', type: 'fileChange' },
    });

    assert.equal(emitted.length, 1);
    const ev = emitted[0] as unknown as AnyEv;
    assert.equal(ev['kind'], 'tool_call');
    assert.equal(ev['toolCallId'], 'item-002');
    assert.equal(ev['title'], 'Edit files');
    assert.equal(ev['kindType'], 'edit');
  });

  test('item/started with dynamicToolCall type emits real tool name', () => {
    const { emitted, feed } = makeTranslator();

    feed('item/started', {
      item: {
        id: 'item-dyn',
        type: 'dynamicToolCall',
        namespace: 'image_gen',
        tool: 'imagegen',
        arguments: { prompt: 'cat' },
      },
    });

    assert.equal(emitted.length, 1);
    const ev = emitted[0] as unknown as AnyEv;
    assert.equal(ev['kind'], 'tool_call');
    assert.equal(ev['toolCallId'], 'item-dyn');
    assert.equal(ev['title'], 'image_gen.imagegen');
    assert.ok(typeof ev['detail'] === 'string' && (ev['detail'] as string).includes('cat'));
  });

  test('item/started with webSearch type emits tool_call', () => {
    const { emitted, feed } = makeTranslator();

    feed('item/started', {
      item: { id: 'item-004', type: 'webSearch', query: 'typescript docs' },
    });

    assert.equal(emitted.length, 1);
    const ev = emitted[0] as unknown as AnyEv;
    assert.equal(ev['kind'], 'tool_call');
    assert.equal(ev['toolCallId'], 'item-004');
    assert.equal(ev['title'], 'Search typescript docs');
    assert.ok(typeof ev['detail'] === 'string' && (ev['detail'] as string).includes('typescript'));
  });

  test('item/completed for agentMessage (streamed) emits nothing', () => {
    const { emitted, feed } = makeTranslator();

    feed('item/completed', {
      item: { id: 'item-007', type: 'agentMessage', text: 'done' },
    });

    assert.equal(emitted.length, 0);
  });

  // ── Output deltas ───────────────────────────────────────────────────────────

  test('item/commandExecution/outputDelta emits tool_call_update in_progress', () => {
    const { emitted, feed } = makeTranslator();

    feed('item/started', {
      item: {
        id: 'item-001',
        type: 'commandExecution',
        command: 'head package.json',
        commandActions: [
          {
            type: 'read',
            command: 'head package.json',
            name: 'package.json',
            path: '/repo/package.json',
          },
        ],
      },
    });
    feed('item/commandExecution/outputDelta', { itemId: 'item-001', delta: 'stdout line\n' });

    assert.equal(emitted.length, 2);
    const ev = emitted[1] as unknown as AnyEv;
    assert.equal(ev['kind'], 'tool_call_update');
    assert.equal(ev['toolCallId'], 'item-001');
    assert.equal(ev['status'], 'in_progress');
    assert.equal((emitted[0] as unknown as AnyEv)['kindType'], 'read');
    assert.equal(ev['kindType'], undefined, 'an update carries a kind only when it changes');
    assert.ok(typeof ev['detail'] === 'string' && (ev['detail'] as string).includes('stdout'));
  });

  test('thread/tokenUsage/updated clamps active usage to 100 percent', () => {
    const { emitted, feed } = makeTranslator();

    feed('thread/tokenUsage/updated', {
      tokenUsage: {
        total: { totalTokens: 450_000 },
        last: { totalTokens: 250_000 },
        modelContextWindow: 200_000,
      },
    });

    assert.deepEqual(emitted, [{ kind: 'context_usage', contextUsagePercentage: 100, turnTokens: { totalTokens: 250_000 } }]);
  });

  test('usage keeps the last request\'s counts and adds the turn\'s own from the thread total, as the turn runs and at its end', () => {
    const { emitted, feed, startTurn } = makeTranslator();
    startTurn();
    // A resumed thread had spent 1,000 tokens before this turn's two requests.
    feed('thread/tokenUsage/updated', { tokenUsage: { modelContextWindow: 200_000,
      total: { totalTokens: 1_500, inputTokens: 1_350, outputTokens: 150 },
      last: { totalTokens: 500, inputTokens: 450, outputTokens: 50 } } });
    feed('thread/tokenUsage/updated', { tokenUsage: { modelContextWindow: 200_000,
      total: { totalTokens: 2_200, inputTokens: 1_980, outputTokens: 220 },
      last: { totalTokens: 700, inputTokens: 630, outputTokens: 70 } } });
    feed('turn/completed', { turn: { status: 'completed' } });

    assert.deepEqual(emitted.filter((event) => event.kind === 'context_usage').map((event) => (event as AnyEv)['turnTokens']), [
      { totalTokens: 500, inputTokens: 450, outputTokens: 50 },
      { totalTokens: 1_200, inputTokens: 1_080, outputTokens: 120 },
    ]);
    const usage = emitted.find((event) => event.kind === 'usage_summary') as AnyEv;
    assert.equal(usage['inputTokens'], 630);
    assert.deepEqual(usage['turnTokens'], { totalTokens: 1_200, inputTokens: 1_080, outputTokens: 120 });
  });

  test('thread/tokenUsage/updated without modelContextWindow emits nothing', () => {
    const { emitted, feed } = makeTranslator();

    feed('thread/tokenUsage/updated', {
      total: { totalTokens: 10_000 },
    });

    assert.equal(emitted.length, 0);
  });

  test('failed turn emits runtime_error with the nested Codex message', () => {
    const { emitted, feed } = makeTranslator();

    feed('error', {
      error: { message: 'Unable to decode local image', additionalDetails: 'invalid PNG data' },
      willRetry: false,
    });
    feed('turn/completed', {
      turn: {
        status: 'failed',
        error: { message: 'Unable to decode local image', additionalDetails: 'invalid PNG data' },
      },
    });

    assert.equal(emitted.length, 3);
    const ev = emitted[1] as unknown as AnyEv;
    assert.equal(ev['kind'], 'runtime_error');
    assert.equal(ev['error'], 'Unable to decode local image: invalid PNG data');
    assert.deepEqual(emitted[2], { kind: 'turn_end', stopReason: 'error' });
  });

  // ── MCP startup failure ─────────────────────────────────────────────────────

  test('mcpServer/startupStatus/updated with status failed emits mcp_server_error', () => {
    const { emitted, feed } = makeTranslator();

    feed('mcpServer/startupStatus/updated', {
      status: 'failed',
      name: 'my-mcp-server',
      error: 'connection refused',
    });

    assert.equal(emitted.length, 1);
    const ev = emitted[0] as unknown as AnyEv;
    assert.equal(ev['kind'], 'mcp_server_error');
    assert.equal(ev['serverName'], 'my-mcp-server');
    assert.equal(ev['error'], 'connection refused');
  });

  // ── Robustness: missing/undefined fields ────────────────────────────────────

  test('item/started with missing item fields does not throw', () => {
    const { emitted, feed } = makeTranslator();

    // item with no id, no type — should not throw
    assert.doesNotThrow(() => {
      feed('item/started', { item: {} });
    });
    // type is '' — not in TOOL_ITEM_TYPES → no emit
    assert.equal(emitted.length, 0);
  });

  test('item/completed with missing item id emits tool_call_update with empty toolCallId', () => {
    const { emitted, feed } = makeTranslator();

    assert.doesNotThrow(() => {
      feed('item/completed', { item: { type: 'commandExecution' } });
    });

    assert.equal(emitted.length, 1);
    const ev = emitted[0] as unknown as AnyEv;
    assert.equal(ev['kind'], 'tool_call_update');
    assert.equal(ev['toolCallId'], '');
  });

  test('malformed error notification falls back safely when the turn fails', () => {
    const { emitted, feed } = makeTranslator();

    assert.doesNotThrow(() => {
      feed('error', { message: 42 as unknown as string });
    });
    feed('turn/completed', { turn: { status: 'failed' } });

    assert.equal(emitted.length, 3);
    const ev = emitted[1] as unknown as AnyEv;
    assert.equal(ev['kind'], 'runtime_error');
    assert.equal(ev['error'], 'Codex runtime error');
  });

  test('compaction item and interrupted status stay honest', () => {
    const { emitted, feed, startTurn } = makeTranslator();
    feed('item/started', { item: { id: 'c1', type: 'compaction' } });
    assert.equal(emitted[0]?.kind, 'compaction_start');
    feed('item/completed', { item: { id: 'c1', type: 'compaction' } });
    assert.equal(emitted[1]?.kind, 'compaction_end');
    startTurn();
    feed('turn/completed', { turn: { status: 'interrupted' } });
    const turnEnd = emitted.find((e) => e.kind === 'turn_end');
    assert.equal(turnEnd && 'stopReason' in turnEnd ? turnEnd.stopReason : '', 'cancelled');
  });

  // ── Images ──────────────────────────────────────────────────────────────

  test('imageView is a read chip named after the file', () => {
    const { emitted, feed } = makeTranslator();
    const item = { id: 'v1', type: 'imageView', path: '/work/shots/login.png' };
    feed('item/started', { item });
    feed('item/completed', { item });
    assert.deepEqual(emitted.map((e) => e.kind), ['tool_call', 'tool_call_update']);
    for (const ev of emitted as unknown as AnyEv[]) assert.equal(ev['toolName'], 'view_image');
    const [call, update] = emitted as unknown as AnyEv[];
    assert.deepEqual([call!['kindType'], call!['title'], call!['status']], ['read', 'View image login.png', 'pending']);
    assert.deepEqual([update!['kindType'], update!['title'], update!['status']], [undefined, '', 'completed']);
  });

  test('imageGeneration chip never carries the image bytes, and fails on a failure', () => {
    const { emitted, feed } = makeTranslator();
    const result = 'QUJD'.repeat(50_000);
    const item = { id: 'g1', type: 'imageGeneration', status: 'completed', result, revisedPrompt: 'a red fox', savedPath: '/h/generated_images/t/g1.png' };
    feed('item/started', { item: { ...item, result: '' } });
    feed('item/completed', { item });
    feed('item/completed', { item: { ...item, id: 'g2', status: 'failed', failure: { message: 'blocked' } } });
    const updates = emitted.filter((e) => e.kind === 'tool_call_update') as unknown as AnyEv[];
    assert.equal(updates.length, 2);
    // g1's update keeps g1's title and kind (""); g2 opens with its completion.
    assert.deepEqual(emitted.map((ev) => [(ev as unknown as AnyEv)['title'], (ev as unknown as AnyEv)['kindType']]),
      [['Generate image', 'other'], ['', undefined], ['Generate image', 'other']]);
    for (const ev of emitted as unknown as AnyEv[]) {
      assert.equal(ev['toolName'], 'image_gen');
      assert.equal(ev['detail'], 'a red fox');
      assert.ok(!String(ev['output'] ?? '').includes('QUJD'));
      assert.ok(!String(ev['inputJson'] ?? '').includes('QUJD'));
    }
    assert.equal(updates[0]!['status'], 'completed');
    assert.equal(updates[1]!['status'], 'failed');
  });

  // ── Plan ────────────────────────────────────────────────────────────────

  test('turn/plan/updated becomes a plan, dropping empty steps; an empty list clears it', () => {
    const { emitted, feed } = makeTranslator();
    feed('turn/plan/updated', { explanation: 'x', plan: [
      { step: 'Read', status: 'completed' }, { step: 'Edit', status: 'inProgress' }, { step: '  ', status: 'pending' }, { step: 'Test', status: 'pending' },
    ] });
    feed('turn/plan/updated', { plan: [] });
    assert.deepEqual(emitted, [
      { kind: 'plan', entries: [
        { content: 'Read', status: 'completed', priority: 'medium' },
        { content: 'Edit', status: 'in_progress', priority: 'medium' },
        { content: 'Test', status: 'pending', priority: 'medium' },
      ] },
      { kind: 'plan', entries: [] },
    ]);
  });
});
