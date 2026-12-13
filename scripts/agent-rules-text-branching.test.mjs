import assert from 'node:assert/strict';
import test from 'node:test';
import { assertRatchet, compareBaseline, keyed, lineOf, parse, productSources, read, snippet, ts } from './lib/agent-rules.mjs';

// Code branches on a status or an error code, never on the text of
// error.message or statusDetail: that text is written for people, changes
// with a CLI release or a translation, and nothing fails when it does.
// Reading, logging, showing or forwarding the text is fine. Titles are left
// out: tool-call titles serve as protocol ids.

const BASELINE = 'scripts/agent-rules-text-branching.baseline.json';
const SOURCE_DIRS = ['backend/src', 'frontend/src', 'runtime/src', 'shared/src'];
const TEXT_PROPS = new Set(['message', 'statusDetail']);
const STRING_TESTS = new Set(['includes', 'startsWith', 'endsWith', 'match', 'indexOf', 'search']);
const SAME_TEXT = new Set(['toLowerCase', 'toUpperCase', 'toLocaleLowerCase', 'toLocaleUpperCase', 'trim', 'trimStart', 'trimEnd', 'toString', 'normalize']);
const EQUALITY = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken,
]);
const FALLBACK = new Set([ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken]);
const FIX = 'Branch on a status or an error code (error.code, TURN_ERROR_CODES in shared/src/turnErrors.ts, an HTTP status), not on message or statusDetail text.'
  + ' If the producer sends no code, add one there.';

const isFunction = (node) => ts.isFunctionLike(node) || ts.isSourceFile(node);

/**
 * Locals by function: `const message = error instanceof Error ? error.message
 * : String(error)` makes `message` the same text under another name. Each
 * entry says whether the local holds error text.
 */
function localsByScope(source, isErrorText) {
  const scopes = new Map();
  const declare = (scope, name, pos, alias) => {
    if (!scopes.has(scope)) scopes.set(scope, []);
    scopes.get(scope).push({ name, pos, alias });
  };
  const holdsText = (init) => (ts.isConditionalExpression(init)
    ? holdsText(init.whenTrue) || holdsText(init.whenFalse)
    : ts.isParenthesizedExpression(init) ? holdsText(init.expression) : isErrorText(init));
  const visit = (node, scope) => {
    const inner = isFunction(node) ? node : scope;
    if (ts.isParameter(node) && ts.isIdentifier(node.name)) declare(inner, node.name.text, node.pos, false);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      declare(inner, node.name.text, node.end, Boolean(node.initializer) && holdsText(node.initializer));
    }
    ts.forEachChild(node, (child) => visit(child, inner));
  };
  visit(source, source);
  return scopes;
}

/** The declaration an identifier refers to: the nearest one before it, innermost function first. */
function declarationOf(scopes, identifier) {
  for (let scope = identifier.parent; scope; scope = scope.parent) {
    if (!isFunction(scope)) continue;
    const before = (scopes.get(scope) ?? []).filter((local) => local.name === identifier.text && local.pos <= identifier.pos);
    if (before.length) return before[before.length - 1];
  }
  return null;
}

const isText = (node) => (ts.isStringLiteralLike(node) && node.text !== '');

/** Places where a module's code decides on the text of a message or statusDetail. */
function textBranches(file, text) {
  if (!/\bmessage\b|\bstatusDetail\b/.test(text)) return [];
  const source = parse(file, text);
  let scopes = new Map();
  /**
   * Whether `node` is the text of a `.message` or `statusDetail`: the property
   * itself, a `statusDetail` variable, a local that holds one, or that text
   * through a wrapper that keeps it text (`String(x)`, `x.toLowerCase()`,
   * `x ?? ''`, `x as string`).
   */
  const isErrorText = (node) => {
    if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)) return isErrorText(node.expression);
    if (ts.isPropertyAccessExpression(node)) return TEXT_PROPS.has(node.name.text);
    if (ts.isIdentifier(node)) return node.text === 'statusDetail' || Boolean(declarationOf(scopes, node)?.alias);
    if (ts.isBinaryExpression(node) && FALLBACK.has(node.operatorToken.kind)) return isErrorText(node.left);
    if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression) && node.expression.text === 'String') return node.arguments.length === 1 && isErrorText(node.arguments[0]);
      if (ts.isPropertyAccessExpression(node.expression) && SAME_TEXT.has(node.expression.name.text)) return isErrorText(node.expression.expression);
    }
    return false;
  };
  scopes = localsByScope(source, isErrorText);
  const found = [];
  const add = (node) => found.push({ file, line: lineOf(source, node), text: snippet(source, node) });
  const visit = (node) => {
    if (ts.isBinaryExpression(node) && EQUALITY.has(node.operatorToken.kind)) {
      // An empty string asks "is there a message", not "which message".
      if ((isErrorText(node.left) && isText(node.right)) || (isErrorText(node.right) && isText(node.left))) add(node);
    } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      if (STRING_TESTS.has(method) && isErrorText(node.expression.expression)) add(node);
      else if (method === 'test' && node.arguments.length === 1 && isErrorText(node.arguments[0])) add(node);
    } else if (ts.isSwitchStatement(node) && isErrorText(node.expression)
      && node.caseBlock.clauses.some((clause) => ts.isCaseClause(clause) && isText(clause.expression))) {
      add(node.expression);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test('product code does not branch on message or statusDetail text', () => {
  const findings = keyed(productSources(SOURCE_DIRS).flatMap((file) => textBranches(file, read(file))));
  assertRatchet({ baselineFile: BASELINE, findings, fix: FIX });
});

test('the scan flags decisions on the text and passes reading it', () => {
  const bad = [
    "if (error.message === 'Session not found') retry();",
    "if ('aborted' !== err?.message) fail();",
    "if (error.message.includes('ENOENT')) return null;",
    "if ((error.message ?? '').toLowerCase().startsWith('rate limit')) wait();",
    'if (String(e.message).endsWith("timed out")) again();',
    'if (/not signed in/i.test(error.message)) signIn();',
    'if (PATTERN.test(turn.statusDetail)) hide();',
    'if (error.message.match(/quota/)) stop();',
    'const at = (err as Error).message.indexOf("429");',
    'if (statusDetail.search(/busy/) >= 0) wait();',
    "switch (error.message) { case 'busy': wait(); break; default: fail(); }",
    'const gone = turn.statusDetail === `gone`;',
    "function a(err) { const message = err instanceof Error ? err.message : String(err); return /not found/.test(message) ? 404 : 500; }",
    "function b(e) { const msg = String(e?.message ?? e).toLowerCase(); return msg.includes('database is locked'); }",
  ];
  assert.deepEqual(textBranches('bad.ts', bad.join('\n')).map((finding) => finding.line), bad.map((_, index) => index + 1));

  const good = [
    "// if (error.message === 'x') is what this rule forbids",
    "const text = \"error.message.includes('x')\";",
    'logger.warn(`failed: ${error.message}`);',
    'res.status(500).json({ error: error.message });',
    "const detail = error.message ?? 'Unknown error';",
    "if (error.code === 'turn_active') retry();",
    "if (!error.message || error.message === '') return fallback;",
    'if (error.message === previous.message) return;',
    "if (message.role === 'user' && message.text.includes('@')) mention();",
    'if (error.message.length > 200) truncate();',
    "if (turn.status === 'failed' && turn.statusDetail) show(turn.statusDetail);",
    "switch (error.code) { case 'busy': wait(); break; default: fail(); }",
    "function c(input) { const message = input.trim(); return message.startsWith('/') ? command(message) : chat(message); }",
    "function d(err) { const message = err.message; return (message: string) => message.startsWith('/'); }",
    "function e(err) { const message = err.message; report(message); }",
  ];
  assert.deepEqual(textBranches('good.ts', good.join('\n')), []);
});

test('a finding is keyed by file and code, not by line', () => {
  const twice = "if (e.message.includes('a')) a();\n\nif (e.message.includes('a')) b();";
  assert.deepEqual(keyed(textBranches('x.ts', twice)).map((finding) => finding.key),
    ["x.ts\te.message.includes('a')", "x.ts\te.message.includes('a') #2"]);
});

test('the baseline only shrinks: a new finding fails, and so does an entry that no longer occurs', () => {
  const [first, second] = keyed(textBranches('x.ts', "if (e.message.includes('a')) a();\nif (e.message === 'b') b();"));
  assert.deepEqual(compareBaseline([first.key, 'x.ts\tgone'], [first, second]), { added: [second], stale: ['x.ts\tgone'] });
  const known = JSON.parse(read(BASELINE));
  const current = known.map((key) => ({ key, file: key.split('\t')[0], line: 1, text: key.split('\t')[1] }));
  assert.throws(() => assertRatchet({ baselineFile: BASELINE, findings: [...current, first], fix: FIX }), /1 new:\n {2}x\.ts:1 .*\nBranch on a status or an error code/s);
  assert.throws(() => assertRatchet({ baselineFile: BASELINE, findings: current.slice(1) }), /1 entry of .* no longer occurs\. The baseline only shrinks: delete/);
});
