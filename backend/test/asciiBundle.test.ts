import assert from 'node:assert/strict';
import { isAscii } from 'node:buffer';
import { test } from 'node:test';
import vm from 'node:vm';

type AsciiSource = (source: string) => Promise<{ source: string; changed: boolean; reason?: string }>;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { asciiSource } = require('../scripts/asciiBundle.mjs') as { asciiSource: AsciiSource };

const run = (source: string) => {
  const exports: Record<string, unknown> = {};
  vm.runInNewContext(source, { exports });
  return exports;
};

test('escapes comments and regular expressions into ASCII that does the same', async () => {
  const source = [
    '/** §2.6 — the check-in’s limits */',
    'exports.dash = /[·—]x/.test("—x");',
    'exports.cjk = /^[⺀-鿿]+$/u.test("中文");',
    'exports.emoji = /😀/u.test("😀") && /^[😀]$/u.test("😀") && /😀/.test("😀");',
    'exports.named = /(?<名>\\d+)/.exec("42").groups.名;',
    'exports.text = "—" + `t—${1}`; // trailing — comment',
  ].join('\n');
  const result = await asciiSource(source);
  assert.equal(result.changed, true);
  assert.ok(isAscii(Buffer.from(result.source)));
  assert.deepEqual(run(result.source), run(source));
  assert.deepEqual(run(source), { dash: true, cjk: true, emoji: true, named: '42', text: '—t—1' });
});

test('leaves a bundle whose tagged template has non-ASCII text as it is', async () => {
  const source = 'exports.raw = String.raw`a·b`; // ·';
  const result = await asciiSource(source);
  assert.equal(result.changed, false);
  assert.equal(result.source, source);
  assert.match(result.reason ?? '', /tagged template/);
});

test('leaves code a line separator ends a comment before as it is', async () => {
  const source = 'exports.a = 1; // note\u2028exports.b = 2;';
  assert.deepEqual(run(source), { a: 1, b: 2 });
  const result = await asciiSource(source);
  assert.equal(result.changed, false);
  assert.equal(result.source, source);
});

test('leaves a non-ASCII character after a backslash as it is', async () => {
  const source = 'exports.a = /\\·/.test("·");';
  const result = await asciiSource(source);
  assert.equal(result.changed, false);
  assert.equal(result.source, source);
});

test('an ASCII bundle needs nothing', async () => {
  const source = 'exports.a = /x/.test("x"); // plain';
  assert.deepEqual(await asciiSource(source), { source, changed: false });
});
