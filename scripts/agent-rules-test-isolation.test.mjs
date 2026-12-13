import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join, posix } from 'node:path';
import test from 'node:test';
import { filesUnder, lineOf, parse, read, root, ts } from './lib/agent-rules.mjs';

// What keeps each test suite on its own ground: package tests import only
// their package, E2E specs run against the mock API, files run isolated, and
// a switch that rewrites a reviewed fixture needs a second, explicit yes.

const SOURCE = /\.(?:[cm]?[jt]s|tsx)$/;

// runtime/test, review/test and shared/test hold the tests that need only
// their package. A test of Michi's host, database, routes, server or the Crew
// App packaging lives in backend/test; a frontend parity test lives in frontend/.
const PACKAGE_TESTS = ['runtime/test', 'review/test', 'shared/test'];
const APP_CODE = /^(?:backend|frontend|crew-app|electron)(?:\/|$)|^michi-(?:backend|frontend)(?:\/|$)/;

/** Imports, requires and require.resolve calls of a module that reach into the app: `<file>:<line> <specifier>` each. */
function appImports(file, text) {
  const source = parse(file, text);
  const found = [];
  const check = (node, specifier) => {
    const target = specifier.startsWith('.') ? posix.normalize(posix.join(posix.dirname(file), specifier)) : specifier;
    if (APP_CODE.test(target)) found.push(`${file}:${lineOf(source, node)} ${specifier}`);
  };
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      check(node, node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.arguments.length >= 1 && ts.isStringLiteralLike(node.arguments[0])) {
      const callee = node.expression;
      const loads = callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require')
        || (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'require' && callee.name.text === 'resolve');
      if (loads) check(node, node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test('runtime, review and shared tests import nothing from the backend, the frontend or the Crew App', () => {
  const files = PACKAGE_TESTS.flatMap((directory) => filesUnder(directory, SOURCE));
  assert.ok(files.length > 50, 'the package test directories were not found');
  assert.deepEqual(files.flatMap((file) => appImports(file, read(file))), [],
    'A test here needs only its package. Move a test that uses Michi\'s host, database, routes, server or crew-app packaging to backend/test'
    + ' (run it with `npm run test:file -w backend -- test/<name>.test.ts`), and a frontend parity test to frontend/src.');

  assert.deepEqual(appImports('runtime/test/x.test.ts', [
    "import { ChatHub } from '../../backend/src/agents/chatHub';",
    "import { runtime } from '../src/core/runtime';",
    "const app = require('../../crew-app/server.js');",
    "const dist = require.resolve('../../backend/dist/crewAcp.js');",
    "const store = await import('../../frontend/src/state/chatStore');",
    "import type { Db } from 'michi-backend/src/services/db';",
    "import { TURN_ERROR_CODES } from 'michi-shared';",
    "// import '../../backend/src/server' would be wrong",
  ].join('\n')).map((entry) => entry.split(' ')[0]), ['runtime/test/x.test.ts:1', 'runtime/test/x.test.ts:3', 'runtime/test/x.test.ts:4', 'runtime/test/x.test.ts:5', 'runtime/test/x.test.ts:6']);
});

// The E2E suite needs no backend, SQLite, authentication service or agent CLI: fixtures
// intercept every /api/** request (e2e/fixtures/mockApi.ts and the fixtures
// built on it), and Playwright starts only the Vite frontend.
/** Specs that open no app page, so have nothing to mock. Only shrinks. */
const SPECS_WITHOUT_APP = ['e2e/specs/pages-components-security.spec.ts'];
const STARTS_BACKEND = /\bbackend\b|\bserver\.js\b|\bnpm (?:run )?start\b|\bnpm run (?:dev|server|electron:dev|remote:[\w-]+)(?![\w:-])/;

/** Whether a spec imports a fixture module (not only its types). */
function importsFixture(file, text) {
  return parse(file, text).statements.some((node) => ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly
    && /^\.\.\/fixtures\//.test(node.moduleSpecifier.text));
}

/** The `command` strings of `webServer` in a Playwright config, with `${...}` parts left out. */
function webServerCommands(file, text) {
  const commands = [];
  const strings = (node) => {
    if (ts.isStringLiteralLike(node)) commands.push(node.text);
    else if (ts.isTemplateExpression(node)) commands.push([node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(' '));
    else ts.forEachChild(node, strings);
  };
  const visit = (node, inWebServer) => {
    const isNamed = (name) => ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteralLike(node.name)) && node.name.text === name;
    if (inWebServer && isNamed('command')) strings(node.initializer);
    else ts.forEachChild(node, (child) => visit(child, inWebServer || isNamed('webServer')));
  };
  visit(parse(file, text), false);
  return commands;
}

test('E2E specs run on the mock fixtures and Playwright starts no backend', () => {
  const specs = filesUnder('e2e/specs', /\.spec\.ts$/);
  assert.ok(specs.length > 100, 'e2e/specs was not found');
  const unmocked = specs.filter((file) => !importsFixture(file, read(file)));
  assert.deepEqual(unmocked.filter((file) => !SPECS_WITHOUT_APP.includes(file)), [],
    'These specs import nothing from e2e/fixtures, so their /api/** requests would reach a real backend.'
    + ' Install the mock first: `import { mockApi } from \'../fixtures/mockApi\'` and `await mockApi(page)`, or a fixture built on it.');
  assert.deepEqual(SPECS_WITHOUT_APP.filter((file) => !unmocked.includes(file)), [], 'These now use a fixture (or are gone): delete them from SPECS_WITHOUT_APP.');

  const commands = webServerCommands('e2e/playwright.config.ts', read('e2e/playwright.config.ts'));
  assert.ok(commands.length > 0, 'e2e/playwright.config.ts: no webServer command was found; update webServerCommands().');
  assert.deepEqual(commands.filter((command) => STARTS_BACKEND.test(command)), [],
    'e2e/playwright.config.ts: webServer starts only the frontend (Vite dev server or preview). The suite must not need a backend: mock the API in a fixture instead.');

  assert.equal(importsFixture('a.spec.ts', "import { test, expect } from '@playwright/test';\nimport { mockApi } from '../fixtures/mockApi';"), true);
  assert.equal(importsFixture('a.spec.ts', "import { test, expect } from '@playwright/test';\nimport type { MockOptions } from '../fixtures/mockApi';\n// ../fixtures/mockApi"), false);
  const config = (command) => `export default defineConfig({ use: { command: 'npm run dev' }, webServer: { command: ${command}, url } });`;
  assert.deepEqual(webServerCommands('c.ts', config('prod ? `npm run shared:build && npm --prefix frontend run preview -- --port ${port}` : "npm --prefix frontend run dev:raw"'))
    .filter((command) => STARTS_BACKEND.test(command)), []);
  for (const bad of ["'npm run dev'", "'npm run shared:build && npm run backend:dev'", '`npm start -- --port ${port}`', "'node backend/dist/server.js'", "'npm run dev:raw -w backend'"]) {
    assert.equal(webServerCommands('c.ts', config(bad)).filter((command) => STARTS_BACKEND.test(command)).length, 1, bad);
  }
});

// Each test file gets a fresh module graph and globals (Vitest's isolate, the
// node runner's one process per file); a suite that passes only without it
// hides state leaking between files.
const ISOLATION_OFF = /--no-isolate\b|--isolate[= ]false\b|\bisolate\s*:\s*false\b|\.isolate[= ]false\b|--(?:experimental-)?test-isolation[= ]none\b/;

test('file isolation is not turned off in the Vitest config or in a script', () => {
  const manifests = ['package.json', ...JSON.parse(read('package.json')).workspaces.map((workspace) => `${workspace}/package.json`)];
  const inScripts = manifests.flatMap((file) => Object.entries(JSON.parse(read(file)).scripts ?? {})
    .filter(([, command]) => ISOLATION_OFF.test(command)).map(([name]) => `${file}: script ${name}`));
  const configs = [...filesUnder('frontend', /^vite(?:st)?\.config\.[cm]?[jt]s$/), ...filesUnder('scripts', /\.(?:[cm]?js|sh)$/).filter((file) => !/\.test\.mjs$/.test(file))];
  assert.ok(configs.includes('frontend/vitest.config.mts'), 'frontend/vitest.config.mts was not found');
  const inFiles = configs.flatMap((file) => read(file).split('\n').flatMap((line, index) => (ISOLATION_OFF.test(line) ? [`${file}:${index + 1}`] : [])));
  assert.deepEqual([...inScripts, ...inFiles], [],
    'Keep file isolation on. If a test needs state from another file, share it through a fixture or setup file;'
    + ' to reduce load lower the workers instead (`npm test -w frontend -- --maxWorkers=2`, backend `--test-concurrency`).');

  for (const off of ['vitest run --no-isolate', 'vitest --isolate=false', 'const commonTest = { globals: true, isolate: false };',
    'vitest --poolOptions.threads.isolate=false', 'node --test --experimental-test-isolation=none test/*.test.ts']) assert.match(off, ISOLATION_OFF);
  for (const on of ['const commonTest = { globals: true, isolate: true };', 'vitest run --maxWorkers=2', 'node --test --test-concurrency=4', '// isolated per file']) {
    assert.doesNotMatch(on, ISOLATION_OFF);
  }
});

// A switch that makes a test rewrite a reviewed fixture counts only with
// MICHI_GOLDEN_WRITE_CONFIRM=1 as well: the preloads below drop every
// inherited variable whose name contains GOLDEN, so one left exported in a
// shell cannot re-baseline a fixture silently.
const CONFIRM = 'MICHI_GOLDEN_WRITE_CONFIRM';
const GUARDS = [
  { tests: 'backend/test', manifest: 'backend/package.json', preload: './test/helpers/isolateUserDirs.cjs' },
  { tests: 'runtime/test', manifest: 'runtime/package.json', preload: './test/helpers/goldenWriteGuard.cjs' },
];
const TEST_DIRS = ['backend/test', 'runtime/test', 'review/test', 'shared/test', 'e2e'];
const WRITE_SWITCH = /(?:^|_)(?:UPDATE|WRITE)(?:_|$)/;

/** Environment switches a test file reads that rewrite a fixture, by name: `{ name, line }` each. */
function writeSwitches(text) {
  return text.split('\n').flatMap((line, index) => [...line.matchAll(/process\.env(?:\.([A-Z][A-Z0-9_]*)|\[\s*['"]([A-Z][A-Z0-9_]*)['"]\s*\])/g)]
    .map((match) => match[1] ?? match[2]).filter((name) => WRITE_SWITCH.test(name)).map((name) => ({ name, line: index + 1 })));
}

test('every switch that rewrites a reviewed fixture needs the golden-write confirmation', () => {
  const files = [...TEST_DIRS.flatMap((directory) => filesUnder(directory, SOURCE)), ...filesUnder('frontend/src', /\.test\.[cm]?tsx?$/)];
  const problems = files.flatMap((file) => writeSwitches(read(file)).flatMap(({ name, line }) => {
    if (!name.includes('GOLDEN')) return [`${file}:${line} ${name}: put GOLDEN in the name (e.g. ${name}_GOLDEN), so the test preload drops it unless ${CONFIRM}=1 is set too`];
    return GUARDS.some((guard) => file.startsWith(`${guard.tests}/`)) ? []
      : [`${file}:${line} ${name}: no preload guards this directory; keep the rewriting test in backend/test or runtime/test, or give this suite a guard and list it in GUARDS`];
  }));
  assert.deepEqual(problems, [], `A test rewrites a reviewed fixture only when its switch and ${CONFIRM}=1 are both set.`);

  for (const guard of GUARDS) {
    const unguarded = Object.entries(JSON.parse(read(guard.manifest)).scripts ?? {})
      .filter(([, command]) => /\bnode\b.*\s--test\b/.test(command) && !command.includes(`--require ${guard.preload}`)).map(([name]) => name);
    assert.deepEqual(unguarded, [], `${guard.manifest}: these scripts run node --test without \`--require ${guard.preload}\`, which drops unconfirmed golden-write switches.`);
  }

  assert.deepEqual(writeSwitches("if (process.env.MICHI_UPDATE_PERMISSION_MATRIX === '1') write();\nconst w = process.env['WRITE_SNAPSHOTS'];\nconst ok = process.env.MICHI_UPDATE_MCP_GOLDEN;"),
    [{ name: 'MICHI_UPDATE_PERMISSION_MATRIX', line: 1 }, { name: 'WRITE_SNAPSHOTS', line: 2 }, { name: 'MICHI_UPDATE_MCP_GOLDEN', line: 3 }]);
  assert.deepEqual(writeSwitches('const dir = process.env.MICHI_DATA_DIR; const port = process.env.E2E_PORT; process.env.MICHI_SELF_UPDATED_AT;'), []);
});

test('the test preloads drop a golden-write switch unless the confirmation is set', () => {
  const kept = (preload, env) => spawnSync(process.execPath, ['--require', join(root, preload), '-e', "process.stdout.write(process.env.MICHI_UPDATE_X_GOLDEN ?? 'dropped')"], {
    cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, MICHI_UPDATE_X_GOLDEN: '1', ...env },
  });
  for (const guard of GUARDS) {
    const preload = posix.join(posix.dirname(guard.manifest), guard.preload);
    const unconfirmed = kept(preload, {});
    assert.equal(unconfirmed.status, 0, `${preload} stopped before the check could run:\n${unconfirmed.stderr.trim()}`);
    assert.equal(unconfirmed.stdout, 'dropped', `${preload} keeps an unconfirmed switch`);
    assert.match(unconfirmed.stderr, new RegExp(`Ignoring MICHI_UPDATE_X_GOLDEN: .*${CONFIRM}=1`));
    assert.equal(kept(preload, { [CONFIRM]: '1' }).stdout, '1', `${preload} drops a confirmed switch`);
  }
});

test('the schema snapshot test names its regenerate command in code, where a failure prints it', () => {
  const file = 'backend/test/schemaSnapshot.test.ts';
  const source = parse(file, read(file));
  let command = null;
  let uses = 0;
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isStringLiteralLike(node.initializer)
      && node.initializer.text.includes('MICHI_UPDATE_SCHEMA_GOLDEN=1')) command = { name: node.name.text, text: node.initializer.text };
    else if (command && ts.isIdentifier(node) && node.text === command.name && ts.isTemplateSpan(node.parent)) uses += 1;
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.ok(command, `${file}: keep the regenerate command in a constant that the failure messages print; nothing else tells the reader how to update the snapshot.`);
  assert.equal(command.text, `MICHI_UPDATE_SCHEMA_GOLDEN=1 ${CONFIRM}=1 npm run test:file -w backend -- test/schemaSnapshot.test.ts`);
  assert.ok(uses >= 2, `${file}: print ${command.name} in the messages for a missing snapshot and for a schema that differs.`);
  assert.ok(JSON.parse(read('backend/package.json')).scripts['test:file'], 'backend/package.json has no test:file script; update the regenerate command.');
});
