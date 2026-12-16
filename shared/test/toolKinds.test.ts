import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalToolStatus, isEndedToolStatus, toolKindForName, upgradeStoredToolCall, upgradeStoredToolKind } from '../src/toolKinds';

// Shapes as data.db holds them (messages.tool_calls), one per kind a runtime
// stored before the runtime layer normalized kinds (counts 2026-12-10).
const codexCommand = JSON.stringify({ type: 'commandExecution', id: 'call_1', command: "/bin/zsh -lc 'ls -la'", status: 'completed' });

test('stored kinds read as the ACP kinds the runtime layer now sends', () => {
  const cases: Array<[{ title: string; kind?: string; inputJson?: string }, string | undefined]> = [
    // Claude: `tool` for every call, its title the tool's name.
    [{ title: 'Bash', kind: 'tool', inputJson: '{"command":"npm test","description":"Run tests"}' }, 'execute'],
    [{ title: 'Write', kind: 'tool', inputJson: '{"file_path":"/w/a.ts","content":"x"}' }, 'edit'],
    [{ title: 'Read', kind: 'tool', inputJson: '{"file_path":"/w/a.ts"}' }, 'read'],
    [{ title: 'Agent', kind: 'tool', inputJson: '{"description":"Find","prompt":"p","subagent_type":"Explore"}' }, 'subagent'],
    [{ title: 'mcp____michi_internal____read_node', kind: 'tool', inputJson: '{"nodeId":"n"}' }, 'other'],
    [{ title: 'ToolSearch', kind: 'tool', inputJson: '{"query":"select:Read"}' }, 'other'],
    // codex: its own words, the native item as input.
    [{ title: 'Shell', kind: 'bash', inputJson: codexCommand }, 'execute'],
    [{ title: 'List w', kind: 'glob', inputJson: codexCommand }, 'search'],
    [{ title: 'Search foo', kind: 'grep', inputJson: codexCommand }, 'search'],
    [{ title: 'read_node', kind: 'tool', inputJson: '{"type":"mcpToolCall","id":"c","server":"michi","tool":"read_node","arguments":{}}' }, 'other'],
    // ACP: `command`.
    [{ title: 'Bash', kind: 'command', inputJson: '{"command":"git status","description":"d","safety":"read"}' }, 'execute'],
    // Pi: `execute` for every call, its title the tool's name.
    [{ title: 'read', kind: 'execute', inputJson: '{"path":"README.md"}' }, 'read'],
    [{ title: 'ls', kind: 'execute', inputJson: '{"path":"."}' }, 'search'],
    [{ title: 'edit', kind: 'execute', inputJson: '{"path":"a.ts","oldText":"a","newText":"b"}' }, 'edit'],
    [{ title: 'bash', kind: 'execute', inputJson: '{"command":"ls"}' }, 'execute'],
    // No kind (an ACP agent's call, an update of a call the stream never opened): read by its name.
    [{ title: 'read_file', inputJson: '{"path":"a.ts"}' }, 'read'],
    [{ title: 'bash', inputJson: '{"command":"npm test"}' }, 'execute'],
    [{ title: 'Bash' }, 'execute'],
    [{ title: 'Grep' }, 'search'],
    [{ title: 'something' }, undefined],
    // Already ACP: kept, also a Kiro shell line titled like one of Pi's tools.
    [{ title: 'Read the mock build script', kind: 'execute', inputJson: '{"command":"cat build.mjs"}' }, 'execute'],
    [{ title: 'ls', kind: 'execute', inputJson: '{"command":"ls"}' }, 'execute'],
    [{ title: 'Replace', kind: 'edit', inputJson: '{"path":"a","oldStr":"x","newStr":"y","replace_all":false}' }, 'edit'],
    [{ title: 'Finding files', kind: 'search', inputJson: '{"pattern":"*.ts"}' }, 'search'],
    [{ title: 'Fetching web content', kind: 'fetch', inputJson: '{"url":"https://x"}' }, 'fetch'],
    [{ title: 'use_subagent', kind: 'subagent' }, 'subagent'],
    [{ title: 'Introspecting', kind: 'other' }, 'other'],
    // A word no runtime meant as a kind.
    [{ title: 'x', kind: 'mystery' }, 'other'],
  ];
  assert.deepEqual(cases.map(([tool]) => upgradeStoredToolKind(tool)), cases.map(([, kind]) => kind));
});

test('the upgrade is idempotent and keeps an already canonical call as it is', () => {
  const stored = { id: 't1', title: 'Bash', kind: 'tool', status: 'completed', inputJson: '{"command":"ls -la"}', output: 'ok' };
  const once = upgradeStoredToolCall(stored);
  assert.deepEqual(once, { ...stored, kind: 'execute' });
  assert.equal(upgradeStoredToolCall(once), once);
  const pi = upgradeStoredToolCall({ title: 'write', kind: 'execute', inputJson: '{"path":"a","content":"b"}' });
  assert.equal(pi.kind, 'edit');
  assert.equal(upgradeStoredToolCall(pi), pi);
});

test('names and statuses', () => {
  assert.deepEqual(['Bash', 'Glob', 'NotebookEdit', 'WebSearch', 'Task', 'grep', 'Skill', ''].map(toolKindForName),
    ['execute', 'search', 'edit', 'fetch', 'subagent', 'search', 'other', 'other']);
  assert.deepEqual(['pending', 'inProgress', 'running', 'completed', 'declined', 'errored', 'interrupted', undefined].map(canonicalToolStatus),
    ['pending', 'in_progress', 'in_progress', 'completed', 'declined', 'failed', '', '']);
  assert.deepEqual(['completed', 'failed', 'declined', 'pending', 'in_progress', 'interrupted', undefined].map(isEndedToolStatus),
    [true, true, true, false, false, false, false]);
});
