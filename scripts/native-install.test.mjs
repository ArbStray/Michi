import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { nodeGypEnvironment, nodePtyWarning, runInstall } from './native-install.mjs';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('installs point node-gyp at a Python it accepts', () => {
  const env = { PATH: '/usr/bin:/opt/py/bin' };
  const found = (name) => (name === 'python3.12' ? '/opt/py/bin/python3.12' : null);
  assert.equal(nodeGypEnvironment(env, () => false, found).npm_config_python, '/opt/py/bin/python3.12');
  // A usable default, an explicit choice, or no newer Python leaves npm alone.
  assert.equal(nodeGypEnvironment(env, () => true, found), env);
  assert.equal(nodeGypEnvironment({ ...env, npm_config_python: '/x' }, () => false, found).npm_config_python, '/x');
  assert.equal(nodeGypEnvironment(env, () => false, () => null), env);
});

test('an install whose node-pty does not load says why in its log', () => {
  const warnings = [];
  const calls = [];
  const status = runInstall(['npm', 'ci'], {
    env: { PATH: '', npm_config_python: '/opt/py/bin/python3.12' },
    run: (command, args, options) => { calls.push([command, args, options.env.npm_config_python]); return { status: 0 }; },
    loadError: () => "Error: Cannot find module 'node-pty'",
    warn: (line) => warnings.push(line),
  });
  assert.equal(status, 0);
  assert.deepEqual(calls, [['npm', ['ci'], '/opt/py/bin/python3.12']]);
  assert.deepEqual(warnings, [[
    "Michi: terminals will be unavailable, node-pty did not load after install (Error: Cannot find module 'node-pty').",
    'Michi: node-gyp used /opt/py/bin/python3.12; it needs Python 3.8 or newer and a C++ compiler.',
    'Michi: install them, then run npm run remote:install here and restart Michi.',
  ].join('\n')]);
});

test('a failed npm keeps its status and a loading node-pty stays quiet', () => {
  const quiet = { env: { PATH: '', PYTHON: '/py' }, loadError: () => null, warn: () => assert.fail('no warning expected') };
  assert.equal(runInstall(['npm', 'ci'], { ...quiet, run: () => ({ status: 7 }) }), 7);
  assert.equal(runInstall(['npm', 'ci'], { ...quiet, run: () => ({ status: 0 }) }), 0);
  assert.equal(nodePtyWarning(null, {}), null);
});

// An npm install or ci that skips the helper drops node-pty on hosts whose
// python3 is 3.7, with nothing in the log (2026-11-30, three releases in a row).
const COMMAND_POSITION_NPM_INSTALL = /(?:^|&&|\|\||;|\(|\bif !?)\s*npm\s+(?:ci|install)\b/;

test('every Michi install runs npm through scripts/native-install.mjs', () => {
  const scripts = Object.entries(JSON.parse(read('package.json')).scripts).map(([name, value]) => [`package.json ${name}`, value]);
  const shellLines = ['install.sh', 'bin/michi', 'backend/src/services/remoteDesktopSetup.ts', 'scripts/remote-control.mjs']
    .flatMap((file) => read(file).split('\n').map((line, index) => [`${file}:${index + 1}`, line]))
    .filter(([, line]) => !line.trim().startsWith('#') && !line.trim().startsWith('//'));
  const bypasses = [...scripts, ...shellLines]
    .filter(([, line]) => COMMAND_POSITION_NPM_INSTALL.test(line))
    .map(([where]) => where);
  assert.deepEqual(bypasses, [], 'run these through node scripts/native-install.mjs');
  assert.equal(JSON.parse(read('package.json')).scripts['remote:setup'], 'npm run remote:install && npm run build');
});
