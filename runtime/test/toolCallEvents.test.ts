import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ToolCallEvents, toolCallKind } from '../src/core/toolCallEvents';

// The one builder of tool_call / tool_call_update (src/core/toolCallEvents.ts):
// what each runtime's translator hands it, and the event it gets back.

test('a call opens pending with its ACP kind and the tool input only, whatever the runtime said', () => {
  const calls = new ToolCallEvents();
  // Claude: a name, no kind. codex: its own kind word for a shell line. Kiro: ACP's kind. ACP: `command`. Pi: a name.
  assert.deepEqual(calls.call({ toolCallId: 'c', title: 'Bash', status: 'in_progress', toolName: 'Bash', input: { command: 'echo hello' } }),
    { kind: 'tool_call', toolCallId: 'c', title: 'Bash', status: 'pending', kindType: 'execute', inputJson: '{"command":"echo hello"}', toolName: 'Bash' });
  assert.equal(calls.call({ toolCallId: 'x', title: 'Shell', status: 'in_progress', kind: 'execute', input: { command: 'ls' } }).kindType, 'execute');
  assert.equal(calls.call({ toolCallId: 'k', title: 'Run command', status: 'pending', kind: 'execute' }).status, 'pending');
  assert.equal(calls.call({ toolCallId: 'a', title: 'Bash', kind: 'command' }).kindType, 'execute');
  assert.equal(calls.call({ toolCallId: 'p', title: 'ls', toolName: 'ls', hostTool: true }).kindType, 'search');
  // A call that arrives already over keeps its end.
  assert.equal(calls.call({ toolCallId: 'done', title: 'Generate image', status: 'completed', kind: 'other' }).status, 'completed');
});

test('kinds: ACP kinds stand, names map, MCP tools and unknown names are other', () => {
  assert.equal(toolCallKind('search', 'Bash'), 'search');
  assert.equal(toolCallKind(undefined, 'Write'), 'edit');
  assert.equal(toolCallKind(undefined, 'Agent'), 'subagent');
  assert.equal(toolCallKind(undefined, 'ToolSearch'), 'other');
  assert.equal(toolCallKind(undefined, undefined), 'other');
  // An MCP server's tool named like one of Pi's is not Pi's.
  assert.equal(toolCallKind(undefined, 'read', 'notion'), 'other');
  assert.equal(toolCallKind('tool', 'read_node', '__michi_internal__'), 'other');
});

test('an update sends a title and a kind only when they change; status in the lifecycle', () => {
  const calls = new ToolCallEvents();
  calls.call({ toolCallId: 't', title: 'Read package.json', kind: 'read', toolName: 'read' });
  // codex repeats the title on completion; Claude backfills the name with the input.
  assert.deepEqual(calls.update({ toolCallId: 't', title: 'Read package.json', status: 'inProgress', toolName: 'read', detail: 'line' }),
    { kind: 'tool_call_update', toolCallId: 't', title: '', status: 'in_progress', detail: 'line', toolName: 'read' });
  const retitled = calls.update({ toolCallId: 't', title: 'Completed: Read package.json', status: 'completed', output: 'ok' });
  assert.deepEqual([retitled.title, retitled.status, retitled.kindType], ['Completed: Read package.json', 'completed', undefined]);
  // A name alone does not overrule the kind the call opened with.
  calls.call({ toolCallId: 'k', title: 'Run', kind: 'execute' });
  assert.equal(calls.update({ toolCallId: 'k', toolName: 'execute_bash' }).kindType, undefined);
  assert.equal(calls.update({ toolCallId: 'unseen', toolName: 'execute_bash', status: 'completed' }).kindType, undefined);
  assert.equal(calls.update({ toolCallId: 'k', kind: 'read' }).kindType, 'read');
  // Unknown words leave the status as it was ("").
  assert.equal(calls.update({ toolCallId: 'k', status: 'whatever' }).status, '');
  assert.deepEqual(['errored', 'error'].map((status) => calls.update({ toolCallId: 'k', status }).status), ['failed', 'failed']);
});

test('a declined call ends declined, not failed, and is forgotten like any ended call', () => {
  const calls = new ToolCallEvents();
  // codex: the user turned the approval down, so the command never ran.
  calls.call({ toolCallId: 'd', title: 'Shell', status: 'inProgress', kind: 'execute' });
  assert.equal(calls.update({ toolCallId: 'd', title: 'Shell', status: 'declined' }).status, 'declined');
  assert.equal(calls.update({ toolCallId: 'd', title: 'Shell', status: 'declined' }).title, 'Shell', 'ended: a later title is sent as is');
  assert.equal(calls.call({ toolCallId: 'late', title: 'Edit', status: 'declined', kind: 'edit' }).status, 'declined');
});

test('a call whose approval the adapter turned down ends declined, whatever the runtime then says short of completed', () => {
  const declined = new Set(['k', 'c', 'a', 'p']);
  const calls = new ToolCallEvents({ declined: (id) => declined.has(id) });
  for (const id of declined) calls.call({ toolCallId: id, title: 'Shell', status: 'pending', kind: 'execute' });
  // Kiro and Claude report the refused call failed; Pi's blocked call errors; agy keeps it in_progress.
  assert.equal(calls.update({ toolCallId: 'k', status: 'failed', output: 'Tool use was rejected' }).status, 'declined');
  assert.equal(calls.update({ toolCallId: 'c', status: 'failed', output: 'denied by user' }).status, 'declined');
  assert.equal(calls.update({ toolCallId: 'a', status: 'in_progress' }).status, 'declined');
  assert.equal(calls.update({ toolCallId: 'p', status: 'error' }).status, 'declined');
  // An update that leaves the status as it was says nothing; a call the runtime says completed did run.
  assert.equal(calls.update({ toolCallId: 'k', title: 'Shell', status: '' }).status, '');
  assert.equal(calls.update({ toolCallId: 'k', status: 'completed' }).status, 'completed');
  // A call nobody declined fails as before.
  assert.equal(calls.update({ toolCallId: 'other', status: 'failed' }).status, 'failed');
});

test('an update of a call it never saw carries what it says', () => {
  const calls = new ToolCallEvents();
  assert.deepEqual(calls.update({ toolCallId: 'u', title: 'Shell', status: 'completed', kind: 'execute', output: 'hi' }),
    { kind: 'tool_call_update', toolCallId: 'u', title: 'Shell', status: 'completed', kindType: 'execute', output: 'hi' });
  assert.deepEqual(calls.update({ toolCallId: 'v', status: 'failed' }),
    { kind: 'tool_call_update', toolCallId: 'v', title: '', status: 'failed' });
});

test('an ended call is forgotten; a large input is capped', () => {
  const calls = new ToolCallEvents();
  calls.call({ toolCallId: 'e', title: 'Bash', toolName: 'Bash' });
  calls.update({ toolCallId: 'e', status: 'completed' });
  // After its end the call is new again: a title is sent as is.
  assert.equal(calls.update({ toolCallId: 'e', title: 'Bash', status: 'completed' }).title, 'Bash');
  const big = calls.call({ toolCallId: 'big', title: 'Write', toolName: 'Write', input: { content: 'x'.repeat(40_000) } });
  assert.equal(big.inputJson?.length, 16 * 1024);
  assert.equal(calls.call({ toolCallId: 'raw', title: 'x', input: '{"a":1}' }).inputJson, '{"a":1}');
});
