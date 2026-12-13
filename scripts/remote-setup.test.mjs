import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const rootPackage = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const backendPackage = JSON.parse(await readFile(new URL('../backend/package.json', import.meta.url), 'utf8'));

test('remote setup installs web, backend, shared and runtime workspaces without Electron', () => {
  assert.equal(rootPackage.scripts?.['remote:setup'], 'npm run remote:install && npm run build');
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
