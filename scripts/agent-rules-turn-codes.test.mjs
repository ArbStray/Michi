import assert from 'node:assert/strict';
import test from 'node:test';
import { assertRatchet, keyed, lineOf, parse, productSources, read, ts } from './lib/agent-rules.mjs';

// A turn error code is a value of TURN_ERROR_CODES (shared/src/turnErrors.ts).
// The wire fields are plain strings, so tsc accepts a code nobody listed, and
// then nothing says whether Retry may run that prompt again
// (TURN_ERROR_ACTIONS in frontend/src/state/turnErrorRecovery.ts is
// exhaustive over the list only). The baseline holds the uses of the one code
// that was unlisted when this check arrived; it only shrinks.

const BASELINE = 'scripts/agent-rules-turn-codes.baseline.json';
const LIST_FILE = 'shared/src/turnErrors.ts';
const FIX = `These turn error codes are not values of TURN_ERROR_CODES. Add each to ${LIST_FILE}, then say in TURN_ERROR_ACTIONS`
  + ' (frontend/src/state/turnErrorRecovery.ts) whether Retry may run the prompt again; tsc asks for that entry.';
const SOURCE_DIRS = ['backend/src', 'frontend/src', 'runtime/src', 'shared/src'];
const CODE_NAMES = new Set(['code', 'errorKind', 'errorCode']);
const TURN_CODE = /^turn_[a-z0-9_]+$/;
const EQUALITY = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken,
]);
const FALLBACK = new Set([ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken]);

/** The values of the `TURN_ERROR_CODES` object literal. */
function listedCodes(text) {
  const source = parse(LIST_FILE, text);
  const codes = [];
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'TURN_ERROR_CODES' && node.initializer) {
      let literal = node.initializer;
      while (ts.isAsExpression(literal) || ts.isSatisfiesExpression(literal) || ts.isParenthesizedExpression(literal)) literal = literal.expression;
      if (ts.isObjectLiteralExpression(literal)) {
        for (const property of literal.properties) {
          if (ts.isPropertyAssignment(property) && ts.isStringLiteralLike(property.initializer)) codes.push(property.initializer.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return codes;
}

/** Whether an expression or declaration name reads as a code: `code`, `error.code`, `node?.errorKind`. */
function namesCode(node) {
  if (!node) return false;
  if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)) return namesCode(node.expression);
  if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) return CODE_NAMES.has(node.text);
  return ts.isPropertyAccessExpression(node) && CODE_NAMES.has(node.name.text);
}

/**
 * Whether a `'turn_*'` literal stands where a code is written or compared:
 * `{ code: 'turn_x' }`, `errorKind: 'turn_x' | 'turn_y'` in a type,
 * `x.code === 'turn_x'`, `case 'turn_x'` of a switch on a code,
 * `['turn_x'].includes(x.code)`, also through `a ? 'turn_x' : b` and `?? 'turn_x'`.
 */
function usedAsCode(literal) {
  let node = literal;
  let parent = node.parent;
  if (ts.isLiteralTypeNode(parent)) {
    for (node = parent, parent = node.parent; ts.isUnionTypeNode(parent) || ts.isParenthesizedTypeNode(parent); node = parent, parent = node.parent);
    return (ts.isPropertySignature(parent) || ts.isParameter(parent) || ts.isVariableDeclaration(parent) || ts.isPropertyDeclaration(parent))
      && parent.type === node && namesCode(parent.name);
  }
  while (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent)
    || (ts.isConditionalExpression(parent) && parent.condition !== node)
    || (ts.isBinaryExpression(parent) && FALLBACK.has(parent.operatorToken.kind))) {
    node = parent;
    parent = node.parent;
  }
  if (ts.isPropertyAssignment(parent) || ts.isVariableDeclaration(parent)) return parent.initializer === node && namesCode(parent.name);
  if (ts.isBinaryExpression(parent) && EQUALITY.has(parent.operatorToken.kind)) return namesCode(parent.left === node ? parent.right : parent.left);
  if (ts.isCaseClause(parent)) return namesCode(parent.parent.parent.expression);
  if (ts.isArrayLiteralExpression(parent)) {
    const call = parent.parent?.parent;
    return Boolean(call) && ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression)
      && call.expression.expression === parent && call.expression.name.text === 'includes' && namesCode(call.arguments[0]);
  }
  return false;
}

/** `'turn_*'` literals a module uses as an error code. */
function turnCodeLiterals(file, text) {
  if (!/turn_/.test(text)) return [];
  const source = parse(file, text);
  const found = [];
  const visit = (node) => {
    if (ts.isStringLiteralLike(node) && TURN_CODE.test(node.text) && usedAsCode(node)) found.push({ file, line: lineOf(source, node), code: node.text });
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test('every turn_* error code in product code is a value of TURN_ERROR_CODES', () => {
  const listed = new Set(listedCodes(read(LIST_FILE)));
  assert.ok(listed.has('turn_active'), `${LIST_FILE} no longer declares TURN_ERROR_CODES as an object literal; update listedCodes().`);
  const unlisted = productSources(SOURCE_DIRS).filter((file) => file !== LIST_FILE)
    .flatMap((file) => turnCodeLiterals(file, read(file)))
    .filter((use) => !listed.has(use.code))
    .map((use) => ({ file: use.file, line: use.line, text: `'${use.code}'` }));
  assertRatchet({ baselineFile: BASELINE, findings: keyed(unlisted), fix: FIX });
});

test('the scan reads the list and finds codes where they are written or compared', () => {
  assert.deepEqual(listedCodes("export const TURN_ERROR_CODES = {\n  /** busy */\n  active: 'turn_active',\n  restarted: 'backend_restarted',\n} as const;"),
    ['turn_active', 'backend_restarted']);

  const codes = [
    "res.status(410).json({ error: 'gone', code: 'turn_a' });",
    "if (refused?.code === 'turn_b') wait();",
    "if ('turn_c' !== errorKind) fail();",
    "const next = { errorKind: failed ? 'turn_d' : undefined };",
    "type Failure = { message: string; errorKind: 'turn_e' | 'turn_f' };",
    "switch (error.code) { case 'turn_g': retry(); break; default: fail(); }",
    "const code = err?.code ?? 'turn_h';",
    "if (['turn_i', 'turn_j'].includes(error.code)) inspect();",
    "function gone(message: string, code: 'turn_k' | 'backend_restarted') {}",
  ];
  assert.deepEqual(turnCodeLiterals('codes.ts', codes.join('\n')).map((use) => use.code),
    ['turn_a', 'turn_b', 'turn_c', 'turn_d', 'turn_e', 'turn_f', 'turn_g', 'turn_h', 'turn_i', 'turn_j', 'turn_k']);

  const other = [
    "// { code: 'turn_x' } is what this rule checks",
    "if (event.type === 'turn_end') finish();",
    "const frame = { type: 'turn_start', turnId };",
    "db.prepare('SELECT turn_id FROM turn_diff');",
    "set('turn_id', patch.turnId);",
    "if (meta.kind === 'turn_completion') done();",
    "return 'turn_ended';",
    "const code = error.code === 'ENOENT' ? 'missing' : 'other';",
  ];
  assert.deepEqual(turnCodeLiterals('other.ts', other.join('\n')), []);
});
