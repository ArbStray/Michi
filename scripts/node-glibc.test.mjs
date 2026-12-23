import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { zstdCompressSync } from 'node:zlib';

import { usePrivateGlibc } from './node-glibc.mjs';

const LOADER = 'usr/lib64/ld-linux-x86-64.so.2';

/** An RPM whose only file is a stand-in loader that runs the program it is given. */
function fakeRpm(root, loader = '#!/bin/sh\nshift 2\nexec "$@"\n') {
  const tree = join(root, 'rpm');
  mkdirSync(join(tree, 'usr/lib64'), { recursive: true });
  writeFileSync(join(tree, LOADER), loader, { mode: 0o755 });
  const cpio = execFileSync('cpio', ['-o', '-H', 'newc', '--quiet'], { cwd: tree, input: `usr\nusr/lib64\n${LOADER}\n` });
  const header = (dataBytes) => {
    const bytes = Buffer.alloc(16 + 16 + dataBytes);
    bytes.writeUInt32BE(0x8eade801, 0);
    bytes.writeUInt32BE(1, 8);
    bytes.writeUInt32BE(dataBytes, 12);
    return bytes;
  };
  // 5 data bytes leave the signature header off its 8-byte boundary.
  return Buffer.concat([Buffer.alloc(96), header(5), Buffer.alloc(3), header(7), zstdCompressSync(cpio)]);
}

function fixture(t, { wrapper = '#!/bin/sh\nexec "/opt/vsc-sysroot/lib/ld-linux-x86-64.so.2" node.elf "$@"\n', loader } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'michi-node-glibc-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'node');
  const node = join(home, 'bin/node');
  mkdirSync(join(home, 'bin'), { recursive: true });
  writeFileSync(join(home, 'bin/node.elf'), '#!/bin/sh\necho "ran $*"\n', { mode: 0o755 });
  writeFileSync(node, wrapper, { mode: 0o755 });
  const rpm = fakeRpm(root, loader);
  const requests = [];
  const logs = [];
  const run = (options = {}) => usePrivateGlibc({
    node, arch: 'x64', packages: [['glibc+1.rpm', createHash('sha256').update(rpm).digest('hex')]],
    fetchFile: async (url) => { requests.push(url); return new Response(rpm); },
    log: (line) => logs.push(line), ...options,
  });
  return { home, node, wrapper, requests, logs, run };
}

test('a Node on the sysroot glibc moves to its own, once', async (t) => {
  const { home, node, requests, run } = fixture(t);
  assert.equal(await run(), true);
  assert.match(requests[0], /\/glibc%2B1\.rpm$/);
  assert.doesNotMatch(readFileSync(node, 'utf8'), /vsc-sysroot/);
  assert.equal(execFileSync(node, ['a b', 'c'], { encoding: 'utf8' }), `ran --require ${home}/compat.cjs a b c\n`);
  assert.deepEqual(readdirSync(home).sort(), ['bin', 'glibc-2.34']);
  assert.equal(await run(), false);
  assert.equal(requests.length, 1);
});

test('a Node that does not use the sysroot is left alone', async (t) => {
  const { node, wrapper, requests, run } = fixture(t, { wrapper: '#!/bin/sh\nexec node "$@"\n' });
  assert.equal(await run(), false);
  assert.equal(readFileSync(node, 'utf8'), wrapper);
  assert.equal(requests.length, 0);
});

for (const [name, setup, options] of [
  ['a failed download', {}, { fetchFile: async () => { throw new Error('offline'); } }],
  ['a wrong checksum', {}, { packages: [['glibc.rpm', '0'.repeat(64)]] }],
  ['a glibc that cannot run Node', { loader: '#!/bin/sh\nexit 1\n' }, {}],
]) {
  test(`${name} keeps the wrapper and leaves nothing behind`, async (t) => {
    const { home, node, wrapper, logs, run } = fixture(t, setup);
    assert.equal(await run(options), false);
    assert.equal(readFileSync(node, 'utf8'), wrapper);
    assert.deepEqual(readdirSync(home), ['bin']);
    assert.ok(!existsSync(`${node}.next`));
    assert.match(logs.join('\n'), /can deadlock/);
  });
}
