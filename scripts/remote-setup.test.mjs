import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { linkTree, reusePlan } from './remote-setup.mjs';

const rootPackage = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const backendPackage = JSON.parse(await readFile(new URL('../backend/package.json', import.meta.url), 'utf8'));

test('remote setup installs web, backend, shared and runtime workspaces without Electron', () => {
  assert.equal(rootPackage.scripts?.['remote:setup'], 'node scripts/remote-setup.mjs');
  const command = rootPackage.scripts?.['remote:install'];
  assert.equal(typeof command, 'string');
  assert.match(command, /^node scripts\/native-install\.mjs npm install /);
  assert.match(command, /--workspace backend/);
  assert.match(command, /--workspace shared/);
  assert.match(command, /--workspace runtime/);
  assert.match(command, /--workspace frontend/);
  assert.match(command, /--include-workspace-root=false/);
});

test('backend links the runtime workspace by path, not by registry version', () => {
  assert.ok(rootPackage.workspaces?.includes('runtime'));
  assert.equal(backendPackage.dependencies?.['michi-runtime'], 'file:../runtime');
});

test('node-pty is optional, so remote setup never fails on building it', () => {
  // Backend terminals use it where it builds; elsewhere they report unavailable.
  assert.ok(rootPackage.optionalDependencies?.['node-pty']);
  assert.ok(backendPackage.optionalDependencies?.['node-pty']);
  for (const pkg of [rootPackage, backendPackage]) {
    assert.equal(pkg.dependencies?.['node-pty'], undefined);
    assert.equal(pkg.devDependencies?.['node-pty'], undefined);
  }
});

// Two checkouts of the same remote build, the way an update has the running one
// and its successor side by side.
function checkouts(change) {
  const root = mkdtempSync(join(tmpdir(), 'michi-remote-setup-'));
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (cwd, file, text) => {
    mkdirSync(join(cwd, file, '..'), { recursive: true });
    writeFileSync(join(cwd, file), text);
  };
  const commit = (cwd, message) => {
    git(cwd, 'add', '-A');
    git(cwd, '-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-qm', message);
  };
  const old = join(root, 'old');
  const next = join(root, 'next');
  git(root, 'init', '-q', '-b', 'dev', old);
  for (const file of ['package-lock.json', 'frontend/src/a.ts', 'shared/src/a.ts', 'backend/src/a.ts', 'runtime/src/a.ts', 'review/src/a.ts']) {
    write(old, file, `${file}\n`);
  }
  commit(old, 'first');
  // What npm install leaves behind, plus the build outputs of that revision.
  write(old, 'node_modules/pkg/index.js', 'module.exports = 1;\n');
  write(old, 'shared/dist/index.js', 'exports.shared = 1;\n');
  write(old, 'frontend/build/index.html', '<html></html>\n');
  git(root, 'clone', '-q', '--branch', 'dev', old, next);
  for (const [file, text] of Object.entries(change)) write(next, file, text);
  commit(next, 'second');
  return { root, old, next, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('an update reuses the packages and build outputs whose sources did not change', () => {
  const fixture = checkouts({ 'frontend/src/a.ts': 'changed\n' });
  try {
    const plan = reusePlan({ root: fixture.next, from: fixture.old });
    assert.equal(plan.linkModules, true, 'the same lockfile means the same installed packages');
    assert.equal(plan.shared, true, 'shared is untouched');
    assert.equal(plan.frontend, false, 'the frontend changed and is built again');
    assert.equal(plan.typecheck, true, 'the backend is untouched, so its typecheck is not run again');

    const backendOnly = checkouts({ 'backend/src/a.ts': 'changed\n' });
    try {
      const other = reusePlan({ root: backendOnly.next, from: backendOnly.old });
      assert.equal(other.frontend, true, 'an untouched frontend keeps its build');
      assert.equal(other.typecheck, false, 'the backend changed and is typechecked again');
      assert.equal(other.shared, true);
    } finally { backendOnly.cleanup(); }
  } finally { fixture.cleanup(); }
});

test('a changed lockfile or another checkout is never reused', () => {
  const fixture = checkouts({ 'package-lock.json': '{"lockfileVersion":3}\n' });
  try {
    const plan = reusePlan({ root: fixture.next, from: fixture.old });
    assert.equal(plan.linkModules, false, 'packages are installed again for a new lockfile');
    assert.equal(plan.shared, false, 'shared is built again against the new packages');
    assert.equal(plan.frontend, false);
    assert.equal(plan.typecheck, false);
    const fresh = reusePlan({ root: fixture.next });
    assert.deepEqual([fresh.linkModules, fresh.shared, fresh.frontend, fresh.typecheck], [false, false, false, false]);
  } finally { fixture.cleanup(); }
});

test('linked packages share their files and keep the links of the source tree', () => {
  const root = mkdtempSync(join(tmpdir(), 'michi-link-tree-'));
  try {
    mkdirSync(join(root, 'from/nested'), { recursive: true });
    writeFileSync(join(root, 'from/nested/file.js'), 'shared\n');
    linkSync(join(root, 'from/nested/file.js'), join(root, 'same-device'));
    symlinkSync('../target', join(root, 'from/nested/link.js'));
    linkTree(join(root, 'from'), join(root, 'to'));

    assert.equal(statSync(join(root, 'to/nested/file.js')).ino, statSync(join(root, 'from/nested/file.js')).ino);
    assert.equal(lstatSync(join(root, 'to/nested/link.js')).isSymbolicLink(), true);
    assert.equal(readlinkSync(join(root, 'to/nested/link.js')), '../target');
    assert.equal(readFileSync(join(root, 'to/nested/file.js'), 'utf8'), 'shared\n');
    // A linked file outlives the directory it was linked from.
    rmSync(join(root, 'from'), { recursive: true, force: true });
    assert.equal(readFileSync(join(root, 'to/nested/file.js'), 'utf8'), 'shared\n');
    assert.equal(existsSync(join(root, 'to/nested/file.js')), true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
