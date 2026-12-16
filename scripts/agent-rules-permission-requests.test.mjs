import assert from 'node:assert/strict';
import test from 'node:test';
import { assertRatchet, keyed, lineOf, parse, productSources, read, snippet, ts } from './lib/agent-rules.mjs';

// A runtime's tool approval is one `permission_request` event, built by
// permissionRequestEvent (runtime/src/core/approvals.ts): the gated call's
// toolCallId, a title from the canonical tool name, one detail format. Each
// adapter once wrote the event itself, and Claude, Codex and Kiro showed the
// same approval three ways (runtimeScenarioMatrix permission-approved). This
// finds object literals `{ kind: 'permission_request', ... }` in product code
// outside the builder. The baseline holds the sites left when the check
// arrived; it only shrinks.

const BASELINE = 'scripts/agent-rules-permission-requests.baseline.json';
const BUILDER_FILE = 'runtime/src/core/approvals.ts';
const FIX = `Build a permission_request with permissionRequestEvent({ requestId, toolCallId, toolName, input, options, source }) from ${BUILDER_FILE}`
  + ' instead of writing the event literal: it gives every runtime the same toolCallId, title and detail.';
const SOURCE_DIRS = ['runtime/src', 'backend/src'];

const unwrap = (node) => {
  let current = node;
  while (ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isParenthesizedExpression(current)) current = current.expression;
  return current;
};

/** `{ kind: 'permission_request', ... }` object literals in a module. */
function permissionRequestLiterals(file, text) {
  if (!text.includes('permission_request')) return [];
  const source = parse(file, text);
  const found = [];
  const visit = (node) => {
    if (ts.isObjectLiteralExpression(node) && node.properties.some((property) => ts.isPropertyAssignment(property)
      && (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) && property.name.text === 'kind'
      && ts.isStringLiteralLike(unwrap(property.initializer)) && unwrap(property.initializer).text === 'permission_request')) {
      found.push({ file, line: lineOf(source, node), text: snippet(source, node, 80) });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test('product code builds permission_request events only with permissionRequestEvent', () => {
  const sites = productSources(SOURCE_DIRS).filter((file) => file !== BUILDER_FILE)
    .flatMap((file) => permissionRequestLiterals(file, read(file)));
  assertRatchet({ baselineFile: BASELINE, findings: keyed(sites), fix: FIX });
});

test('the scan finds the event literal however it is written, and nothing else', () => {
  const written = [
    "queue.push({ kind: 'permission_request', requestId, title: 'Approve?', options });",
    'function* ask() { yield { kind: "permission_request" as const, requestId: 1, title: "x", options: [] }; }',
    "const event = { requestId, 'kind': ('permission_request') satisfies string, title, options };",
  ];
  assert.equal(permissionRequestLiterals('a.ts', written.join('\n')).length, 3);
  const other = [
    "type E = { kind: 'permission_request'; requestId: number };",
    "if (event.kind === 'permission_request') show(event);",
    "push({ sessionUpdate: 'permission_request', requestId });",
    "// { kind: 'permission_request' } is what this rule finds",
    "queue.push(permissionRequestEvent({ requestId, toolName: 'bash', options }));",
  ];
  assert.deepEqual(permissionRequestLiterals('b.ts', other.join('\n')), []);
});
