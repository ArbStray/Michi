import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

type RunBundle = (bundle: string, options?: { cacheDir?: string; writeAfterMs?: number }) => Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { runBundle } = require('../scripts/serverEntry.cjs') as { runBundle: RunBundle };

let root: string;
let cacheDir: string;
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
const cacheFiles = () => (fs.existsSync(cacheDir) ? fs.readdirSync(cacheDir).filter((name) => name.endsWith('.v8')) : []);

function writeBundle(name: string, body: string): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'helper.cjs'), 'module.exports = (n) => n * 2;\n');
  fs.writeFileSync(path.join(dir, 'late.mjs'), 'export const late = "imported";\n');
  const file = path.join(dir, 'serverBundle.js');
  fs.writeFileSync(file, body);
  return file;
}

const BODY = `"use strict";
const twice = require("./helper.cjs");
function answer() { return twice(21); }
exports.answer = answer();
exports.dirname = __dirname;
exports.filename = __filename;
exports.self = module.exports === exports && require.cache[__filename] === module;
exports.late = import("./late.mjs").then((m) => m.late);
`;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-server-entry-'));
  cacheDir = path.join(root, 'cache');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

test('runs the bundle as a CommonJS module, with require, __dirname and import() beside it', async () => {
  const bundle = writeBundle('a', BODY);
  const exports = runBundle(bundle, { cacheDir, writeAfterMs: 60_000 });
  assert.equal(exports.answer, 42);
  assert.equal(exports.dirname, path.dirname(bundle));
  assert.equal(exports.filename, bundle);
  assert.equal(exports.self, true);
  assert.equal(await exports.late, 'imported');
});

test('reads a bundle with non-ASCII text as UTF-8', () => {
  const exports = runBundle(writeBundle('u', 'exports.text = "—·中"; exports.re = /^[·—]$/.test("—");\n'), { cacheDir, writeAfterMs: 60_000 });
  assert.equal(exports.text, '—·中');
  assert.equal(exports.re, true);
});

test('takes the code cache after boot, and the next start uses it without writing another', async () => {
  const bundle = writeBundle('a', BODY);
  runBundle(bundle, { cacheDir, writeAfterMs: 0 });
  await settle();
  const [written] = cacheFiles();
  assert.ok(written, 'a cache file after the first start');
  const before = fs.statSync(path.join(cacheDir, written));
  assert.equal(before.mode & 0o077, 0, 'only this user reads the cache');

  const exports = runBundle(bundle, { cacheDir, writeAfterMs: 0 });
  await settle();
  assert.equal(exports.answer, 42);
  assert.deepEqual(cacheFiles(), [written]);
  const after = fs.statSync(path.join(cacheDir, written));
  assert.equal(after.ino, before.ino, 'a cache the start accepted is not written again');
});

test('a bundle with other bytes of the same length gets a cache of its own, and the old one goes', async () => {
  const bundle = writeBundle('a', BODY);
  runBundle(bundle, { cacheDir, writeAfterMs: 0 });
  await settle();
  const [first] = cacheFiles();

  const changed = BODY.replace('twice(21)', 'twice(12)');
  assert.equal(changed.length, BODY.length);
  fs.writeFileSync(bundle, changed);
  const exports = runBundle(bundle, { cacheDir, writeAfterMs: 0 });
  assert.equal(exports.answer, 24, 'the new bytes run, not the cached ones');
  await settle();
  const files = cacheFiles();
  assert.equal(files.length, 1);
  assert.notEqual(files[0], first);
});

test('another bundle keeps its own cache beside this one', async () => {
  runBundle(writeBundle('a', BODY), { cacheDir, writeAfterMs: 0 });
  runBundle(writeBundle('b', BODY), { cacheDir, writeAfterMs: 0 });
  await settle();
  assert.equal(cacheFiles().length, 2);
});

test('leaves a cache folder others can write unused, and still runs the bundle', { skip: process.platform === 'win32' }, async () => {
  fs.mkdirSync(cacheDir, { mode: 0o777 });
  fs.chmodSync(cacheDir, 0o777);
  const exports = runBundle(writeBundle('a', BODY), { cacheDir, writeAfterMs: 0 });
  await settle();
  assert.equal(exports.answer, 42);
  assert.deepEqual(cacheFiles(), []);
});
