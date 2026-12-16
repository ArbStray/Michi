import assert from 'node:assert/strict';
import test from 'node:test';
import { assertRatchet, keyed, lineOf, parse, productSources, read, snippet, ts } from './lib/agent-rules.mjs';

// The same tool call reads the same on every runtime: its kind, status, title
// and input are Michi's (shared/src/toolKinds.ts), and the one place that
// turns a runtime's words into them is ToolCallEvents
// (runtime/src/core/toolCallEvents.ts). A translator that writes a
// `tool_call` / `tool_call_update` literal itself is a second copy of those
// rules. The baseline only shrinks.

const BASELINE = 'scripts/agent-rules-tool-call-events.baseline.json';
const NORMALIZER = 'runtime/src/core/toolCallEvents.ts';
const FIX = `Build tool_call and tool_call_update events with ToolCallEvents (${NORMALIZER}): call() for a new call, update() for a change to it.`;
// The runtimes' translators: runtime/src/adapters, and Pi's in the backend.
const SOURCE_DIRS = ['runtime/src/adapters', 'backend/src/agents'];
const EVENT_KINDS = new Set(['tool_call', 'tool_call_update']);

function propertyNamed(literal, name) {
  return literal.properties.find((property) => property.name && (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) && property.name.text === name);
}

/**
 * Object literals a module builds as a tool call event: `kind: 'tool_call'`
 * or `'tool_call_update'`, a `kind` that is not a literal beside a
 * `toolCallId` (`{ kind, toolCallId, … }`), or a `kindType`.
 */
function toolCallLiterals(file, text) {
  if (!/tool_call|kindType/.test(text)) return [];
  const source = parse(file, text);
  const found = [];
  const visit = (node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const kind = propertyNamed(node, 'kind');
      let value = kind && ts.isPropertyAssignment(kind) ? kind.initializer : undefined;
      while (value && (ts.isAsExpression(value) || ts.isParenthesizedExpression(value))) value = value.expression;
      const builds = (value && ts.isStringLiteralLike(value) && EVENT_KINDS.has(value.text))
        || (kind && ts.isShorthandPropertyAssignment(kind) && propertyNamed(node, 'toolCallId'))
        || propertyNamed(node, 'kindType');
      if (builds) found.push({ file, line: lineOf(source, node), text: snippet(source, node, 80) });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test('runtime translators build tool call events only through ToolCallEvents', () => {
  const findings = productSources(SOURCE_DIRS).flatMap((file) => toolCallLiterals(file, read(file)));
  assertRatchet({ baselineFile: BASELINE, findings: keyed(findings), fix: FIX });
});

test('the scan finds tool call event literals and nothing else', () => {
  const events = [
    "emit({ kind: 'tool_call', toolCallId: id, title, status: 'in_progress', kindType: 'tool' });",
    'yield { kind: "tool_call_update" as const, toolCallId: id, title: "", status: "completed" };',
    'yield { kind, toolCallId: update.toolCallId, title, status };',
    "const chip = { title: 'Shell', kindType: 'bash' };",
  ];
  assert.equal(toolCallLiterals('events.ts', `function* f() {\n${events.join('\n')}\n}`).length, 4);
  const other = [
    "emit(toolCalls.call({ toolCallId: id, title: name, kind: 'execute' }));",
    "yield { kind: 'subagent_tool_activity', subagentSessionId: id, toolCallId, title };",
    "yield { kind: 'permission_request' as const, toolCallId, title };",
    "const call = { toolCallId: update.toolCallId, kind: update.kind || undefined };",
    "this.emit({ sessionUpdate: 'tool_call', toolCallId: card.id });",
    "type ToolCallEvent = Extract<NormalizedEvent, { kind: 'tool_call' | 'tool_call_update' }>;",
    "// { kind: 'tool_call' } is what this rule checks",
    "const toolKind = ev.kindType;",
  ];
  assert.deepEqual(toolCallLiterals('other.ts', `function* f() {\n${other.join('\n')}\n}`), []);
});
