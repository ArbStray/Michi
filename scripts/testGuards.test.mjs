import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import guards from './testGuards.cjs';

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const ROOT = join(SCRIPTS, '..');
const GUARDS = join(SCRIPTS, 'testGuards.cjs');
// Workspace -> the workspace packages its package.json declares, as in the real checkout.
const WORKSPACES = { frontend: ['review', 'shared'], backend: ['review', 'runtime', 'shared'], shared: [], runtime: ['shared'], review: ['shared'] };

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
}

// A checkout whose workspace packages are linked as npm install links them.
function checkout(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'michi-test-guards-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(join(root, 'package.json'), { workspaces: Object.keys(WORKSPACES), dependencies: { 'michi-shared': 'file:shared' } });
  mkdirSync(join(root, 'node_modules'), { recursive: true });
  for (const [workspace, uses] of Object.entries(WORKSPACES)) {
    const dependencies = Object.fromEntries(uses.map((name) => [`michi-${name}`, `file:../${name}`]));
    write(join(root, workspace, 'package.json'), { name: `michi-${workspace}`, dependencies });
    symlinkSync(`../${workspace}`, join(root, 'node_modules', `michi-${workspace}`));
  }
  return root;
}

// What an Agent Run worktree under an installed checkout looks like before worktree-setup: no node_modules
// of its own, so Node finds the workspace packages of the checkout above it.
function unlinkedWorktree(t) {
  const main = checkout(t);
  const worktree = join(main, 'agent-runs', 'wt');
  write(join(worktree, 'package.json'), readFileSync(join(main, 'package.json'), 'utf8'));
  for (const workspace of Object.keys(WORKSPACES)) {
    write(join(worktree, workspace, 'package.json'), readFileSync(join(main, workspace, 'package.json'), 'utf8'));
  }
  write(join(worktree, '.git'), `gitdir: ${main}/.git/worktrees/wt\n`);
  return { main, worktree };
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const at = (path, seconds) => utimesSync(path, seconds, seconds);

// shared/src and the shared/dist tsc would have built from it at time 2000, sources written at 1000.
function sharedBuild(t, sources = { 'index.ts': 'export * from "./a";\n', 'a.ts': 'export const a = 1;\n' }) {
  const root = checkout(t);
  const src = join(root, 'shared', 'src');
  const dist = join(root, 'shared', 'dist');
  for (const [name, text] of Object.entries(sources)) {
    write(join(src, name), text);
    at(join(src, name), 1000);
  }
  at(src, 1000);
  write(join(dist, 'index.js'), '');
  write(join(dist, '.tsbuildinfo'), {
    fileNames: ['../../node_modules/typescript/lib/lib.es5.d.ts', ...Object.keys(sources).map((name) => `../src/${name}`)],
    // As tsc writes them: an object, or the bare hash when it has nothing else to record.
    fileInfos: [{ version: 'lib' }, ...Object.values(sources).map((text, index) => (index ? sha256(text) : { version: sha256(text), signature: 's' }))],
    version: '5.9.3',
  });
  at(join(dist, 'index.js'), 2000);
  at(join(dist, '.tsbuildinfo'), 2000);
  return { root, src, dist };
}

function runGuard(root, env = {}) {
  const code = `require(${JSON.stringify(GUARDS)}).guardTests({ root: ${JSON.stringify(root)}, sharedBuild: true });`
    + `console.log('tests would run, ' + process.env.${guards.PASSED});`;
  const inherited = { ...process.env };
  delete inherited[guards.PASSED];
  return spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env: { ...inherited, ...env } });
}

test('this checkout passes its own guard, as every test command in it must', () => {
  assert.equal(guards.checkoutProblem(), null);
});

test('A014: a worktree whose dependencies are another checkout\'s is named with the worktree-setup command', (t) => {
  const { main, worktree } = unlinkedWorktree(t);
  assert.equal(guards.unlinkedProblem(main), null);
  assert.equal(guards.unlinkedProblem(worktree), [
    `Dependencies of ${worktree} are not set up: michi-shared from the checkout root resolves to ${join(main, 'shared')}, outside this checkout (and 7 more).`,
    `Fix: node scripts/worktree-setup.mjs ${worktree} --main ${main}  (never npm install in a worktree)`,
  ].join('\n'));
});

test('A014: a main checkout with a missing workspace link is told to install', (t) => {
  const root = checkout(t);
  rmSync(join(root, 'node_modules', 'michi-review'));
  assert.equal(guards.unlinkedProblem(root), [
    `Dependencies of ${root} are not set up: michi-review does not resolve from frontend/ (node_modules missing?) (and 1 more).`,
    `Fix: npm install  (in ${root})`,
  ].join('\n'));
});

test('A014: a checkout with no workspace package to look up fails instead of passing empty', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'michi-test-guards-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(guards.checkResolution(root), [`${join(root, 'package.json')} declares no workspace package to check`]);
});

test('A014: the guard stops a test process before it runs, and lets a sound checkout through once', (t) => {
  const { worktree } = unlinkedWorktree(t);
  const stopped = runGuard(worktree);
  assert.equal(stopped.status, 1);
  assert.match(stopped.stderr, /Fix: node scripts\/worktree-setup\.mjs .* --main /);
  assert.equal(stopped.stdout, '');

  const { root } = sharedBuild(t);
  const passed = runGuard(root);
  assert.equal(passed.status, 0, passed.stderr);
  assert.equal(passed.stdout, `tests would run, ${root}+shared\n`);
  // The test files a runner starts inherit the mark and do not look again.
  assert.equal(runGuard(worktree, { [guards.PASSED]: `${worktree}+shared` }).status, 0);
  // A mark for another checkout, or from a guard that did not check shared/dist, does not count.
  assert.equal(runGuard(worktree, { [guards.PASSED]: `${root}+shared` }).status, 1);
  rmSync(join(root, 'shared', 'dist'), { recursive: true });
  assert.equal(runGuard(root, { [guards.PASSED]: root }).status, 1);
});

test('A014: every test entry point with a preload or config runs the guard', () => {
  const read = (path) => readFileSync(join(ROOT, path), 'utf8');
  assert.match(read('backend/test/helpers/isolateUserDirs.cjs'), /scripts\/testGuards\.cjs'\)\.guardTests\(\{ sharedBuild: true \}\)/);
  assert.match(read('runtime/test/helpers/goldenWriteGuard.cjs'), /scripts\/testGuards\.cjs'\)\.guardTests\(\)/);
  assert.match(read('frontend/vitest.config.mts'), /^createRequire\(import\.meta\.url\)\('\.\.\/scripts\/testGuards\.cjs'\)\.guardTests\(\);$/m);
  assert.match(read('e2e/playwright.config.ts'), /^import '\.\.\/scripts\/requireE2ePort\.cjs';$/m);
  const backend = JSON.parse(read('backend/package.json')).scripts;
  for (const name of ['test:raw', 'test:file', 'test:codex-contract']) {
    assert.match(backend[name], /--require \.\/test\/helpers\/isolateUserDirs\.cjs --test/, `backend ${name}`);
  }
  const runtime = JSON.parse(read('runtime/package.json')).scripts;
  for (const name of ['test', 'test:file']) {
    assert.match(runtime[name], /--require \.\/test\/helpers\/goldenWriteGuard\.cjs --test/, `runtime ${name}`);
  }
});

// frontend's typescript7 (TypeScript 7) declares a `tsc` bin too, and npm links whichever package it installs
// last into node_modules/.bin, so a script that runs `tsc` by name gets either version.
test('package scripts run TypeScript by its path, never the tsc in node_modules/.bin', () => {
  const byName = /(?:^|[\s&;|(])(?:npx\s+)?tsc(?=\s|$)/;
  const packages = ['.', ...JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).workspaces];
  const found = packages.flatMap((dir) => {
    const scripts = JSON.parse(readFileSync(join(ROOT, dir, 'package.json'), 'utf8')).scripts ?? {};
    return Object.entries(scripts).filter(([, command]) => byName.test(command)).map(([name]) => `${dir}/package.json ${name}`);
  });
  assert.deepEqual(found, []);
});

test('A067: a missing shared build stops backend tests with the build command', (t) => {
  const { root, dist } = sharedBuild(t);
  assert.equal(guards.sharedBuildProblem(root), null);
  rmSync(dist, { recursive: true });
  assert.equal(guards.sharedBuildProblem(root),
    `shared/dist/index.js is missing: tests load michi-shared from shared/dist.\nFix: npm run shared:build  (in ${root})`);
  const stopped = runGuard(root);
  assert.equal(stopped.status, 1);
  assert.match(stopped.stderr, /Fix: npm run shared:build/);
});

test('A067: a source edited, added or removed after the build is stale and named', (t) => {
  const { root, src } = sharedBuild(t);
  writeFileSync(join(src, 'a.ts'), 'export const a = 2;\n');
  assert.equal(guards.sharedBuildProblem(root), 'shared/dist is stale: shared/src/a.ts changed after the last build, '
    + `so tests would load the old michi-shared.\nFix: npm run shared:build  (in ${root})`);

  const added = sharedBuild(t);
  write(join(added.src, 'nested', 'b.ts'), 'export const b = 1;\n');
  assert.match(guards.sharedBuildProblem(added.root), /^shared\/dist is stale: shared\/src\/nested\/b\.ts changed after the last build/);

  const removed = sharedBuild(t);
  rmSync(join(removed.src, 'a.ts'));
  assert.match(guards.sharedBuildProblem(removed.root), /^shared\/dist is stale: shared\/src\/a\.ts \(removed\) changed after the last build/);
});

test('A067: sources only touched since the build are current, as tsc rewrites nothing for them', (t) => {
  const { root, src } = sharedBuild(t);
  // A checkout, stash or rebase that restores the same text moves the times of files and directories.
  at(join(src, 'a.ts'), 3000);
  at(src, 3000);
  assert.equal(guards.sharedBuildProblem(root), null);
});

test('A067: without tsc\'s record of what it built, newer sources count as stale and the way out is named', (t) => {
  const { root, src, dist } = sharedBuild(t);
  at(join(src, 'a.ts'), 3000);
  writeFileSync(join(dist, '.tsbuildinfo'), '{}');
  at(join(dist, '.tsbuildinfo'), 2000);
  assert.equal(guards.sharedBuildProblem(root), 'shared/dist is older than shared/src/a.ts, and shared/dist/.tsbuildinfo cannot say '
    + `whether they changed.\nFix: npm run shared:build  (in ${root}); if this repeats, delete shared/dist first`);
});

test('A094: a linked worktree needs E2E_PORT; a main checkout and a chosen port do not', (t) => {
  const root = checkout(t);
  assert.equal(guards.e2ePortProblem({}, root), null);
  write(join(root, guards.MARKER), { main: '/checkouts/main' });
  assert.equal(guards.e2ePortProblem({ E2E_PORT: '3101' }, root), null);
  assert.equal(guards.e2ePortProblem({ MICHI_E2E_PORT: '3101' }, root), null);
  assert.equal(guards.e2ePortProblem({}, root), [
    `E2E_PORT is not set in this linked worktree (${root}): port 3001 belongs to the main checkout's dev server.`,
    'Fix: set an unused port, e.g. E2E_PORT=3101 npm run test:e2e -- e2e/specs/<name>.spec.ts',
  ].join('\n'));
});

// A server answering CHECKOUT_PATH with a status and body, in a child process: devServerOwner waits
// synchronously, so a server in this process could not answer it.
const SERVE = "const [status, body] = [Number(process.argv[1]), process.argv[2]];"
  + "require('node:http').createServer((req, res) => { res.statusCode = status; res.end(body); })"
  + ".listen(0, '127.0.0.1', function () { process.stdout.write(String(this.address().port)); });";

async function serve(t, status, body) {
  const child = spawn(process.execPath, ['-e', SERVE, String(status), body], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  const [port] = await once(child.stdout, 'data');
  return { child, url: `http://127.0.0.1:${port}` };
}

test('A094: Playwright reuses a dev server only when it answers with this checkout', async (t) => {
  const root = checkout(t);
  const owner = async (status, body) => guards.devServerOwner((await serve(t, status, body)).url, root);
  assert.equal(await owner(200, guards.checkoutId(root)), 'own');
  assert.equal(await owner(200, guards.checkoutId(ROOT)), 'other', 'another checkout');
  assert.equal(await owner(200, '<!doctype html>'), 'other', 'a dev server without the answer, as Vite falls back to index.html');
  assert.equal(await owner(404, guards.checkoutId(root)), 'other', 'any other server');
  const stopped = await serve(t, 200, guards.checkoutId(root));
  stopped.child.kill();
  await once(stopped.child, 'exit');
  assert.equal(guards.devServerOwner(stopped.url, root), 'none');
});

// The scripts act on the checkout they live in, so each runs as a copy inside a scratch checkout.
function scratchScripts(t, names) {
  const root = checkout(t);
  mkdirSync(join(root, 'scripts'));
  for (const name of ['testGuards.cjs', ...names]) copyFileSync(join(SCRIPTS, name), join(root, 'scripts', name));
  return root;
}

function runScript(root, name, env = {}) {
  const inherited = { ...process.env };
  delete inherited.E2E_PORT;
  delete inherited.MICHI_E2E_PORT;
  return spawnSync(process.execPath, [join(root, 'scripts', name)], { encoding: 'utf8', env: { ...inherited, ...env } });
}

test('A094: the module e2e/playwright.config.ts imports throws in a linked worktree without E2E_PORT', (t) => {
  const root = scratchScripts(t, ['requireE2ePort.cjs']);
  assert.equal(runScript(root, 'requireE2ePort.cjs').status, 0);
  write(join(root, guards.MARKER), { main: '/checkouts/main' });
  const thrown = runScript(root, 'requireE2ePort.cjs');
  assert.equal(thrown.status, 1);
  assert.match(thrown.stderr, /Error: E2E_PORT is not set in this linked worktree/);
  assert.equal(runScript(root, 'requireE2ePort.cjs', { E2E_PORT: '3101' }).status, 0);
});

test('kill-stale-dev names worktree-setup in a worktree and npm install in a main checkout', (t) => {
  // Without node_modules/michi-runtime the script exits before it looks at any process.
  const root = scratchScripts(t, ['kill-stale-dev.mjs']);
  rmSync(join(root, 'node_modules'), { recursive: true });
  const inMain = runScript(root, 'kill-stale-dev.mjs');
  assert.equal(inMain.status, 1);
  assert.equal(inMain.stderr, `Missing workspace link for runtime/ (node_modules/michi-runtime).\nFix: npm install  (in ${root})\n`);

  writeFileSync(join(root, '.git'), 'gitdir: /checkouts/main/.git/worktrees/wt\n');
  const inWorktree = runScript(root, 'kill-stale-dev.mjs');
  assert.equal(inWorktree.status, 1);
  assert.equal(inWorktree.stderr, 'Missing workspace link for runtime/ (node_modules/michi-runtime).\n'
    + `Fix: node scripts/worktree-setup.mjs ${root} --main /checkouts/main  (never npm install in a worktree)\n`);
});
