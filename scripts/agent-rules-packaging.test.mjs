import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import test from 'node:test';
import { filesUnder, lineOf, parse, productSources, read, root, ts } from './lib/agent-rules.mjs';

// Packaging and build-configuration rules: what the root package.json may
// depend on, what stays removed, which tsconfig carries the unused-code flags,
// that incremental tsconfigs keep separate caches, and how a script starts Electron.

const rootPackage = JSON.parse(read('package.json'));
const packageFiles = ['package.json', ...rootPackage.workspaces.map((workspace) => `${workspace}/package.json`)];
const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

test('the root package.json depends on shell-path only', () => {
  assert.deepEqual(Object.keys(rootPackage.dependencies ?? {}), ['shell-path'],
    'package.json: root "dependencies" are what the packaged Electron main process requires at run time, and that is shell-path.\n'
    + 'The backend ships as a bundle: declare its dependencies in backend/package.json, not here as a packaging allowlist.'
    + ' A build tool goes in devDependencies.');
});

// Removed and not to come back: the React Flow canvas (last present in
// 3a2fcb33^), CRA/Jest/react-scripts (b2460bcc; the suites run on Vitest and
// node --test), and the save_context tool with Project.contexts (04cebeb1).
const REMOVED_PACKAGES = [/^reactflow$/, /^@xyflow\//, /^@reactflow\//, /^react-scripts$/, /^jest$/, /^ts-jest$/, /^babel-jest$/];

function removedDependencies(file, manifest) {
  return DEPENDENCY_FIELDS.flatMap((field) => Object.keys(manifest[field] ?? {})
    .filter((name) => REMOVED_PACKAGES.some((pattern) => pattern.test(name)))
    .map((name) => `${file}: ${field}.${name}`));
}

/** Lines where a module's code has the string 'save_context'. */
function saveContextLiterals(file, text) {
  if (!text.includes('save_context')) return [];
  const source = parse(file, text);
  const lines = [];
  const visit = (node) => {
    if (ts.isStringLiteralLike(node) && node.text === 'save_context') lines.push(`${file}:${lineOf(source, node)}`);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return lines;
}

test('removed dependencies and the save_context tool stay removed', () => {
  assert.deepEqual(packageFiles.flatMap((file) => removedDependencies(file, JSON.parse(read(file)))), [],
    'React Flow (the canvas, removed in 3a2fcb33) and CRA/Jest/react-scripts (b2460bcc) are not to be restored:'
    + ' the UI is the pane shell, and tests run on Vitest (frontend) and node --test.');
  assert.deepEqual(productSources(['backend/src']).flatMap((file) => saveContextLiterals(file, read(file))), [],
    'The save_context tool was removed with Project.contexts (04cebeb1). Reusable material is an artifact: use the artifact tools'
    + ' (the legacy `contexts` table, wire key and AgentToolBridge.saveContext remain for artifacts).');

  assert.deepEqual(removedDependencies('x/package.json', {
    dependencies: { reactflow: '^11', '@xyflow/react': '^12', react: '^19' },
    devDependencies: { jest: '^29', 'react-scripts': '5', '@testing-library/jest-dom': '^6', vitest: '^3' },
  }), ['x/package.json: dependencies.reactflow', 'x/package.json: dependencies.@xyflow/react',
    'x/package.json: devDependencies.jest', 'x/package.json: devDependencies.react-scripts']);
  assert.deepEqual(saveContextLiterals('tools.ts', "// save_context is gone\nconst tools = [{ name: 'save_context' }, { name: 'artifact_save' }];\nbridge.saveContext(x);"), ['tools.ts:2']);
});

/** Why a tsconfig turns on noUnusedLocals outside tsconfig.unused.json, or null. */
function unusedFlagProblem(file, text) {
  if (posix.basename(file) === 'tsconfig.unused.json') return null;
  const { config } = ts.parseConfigFileTextToJson(file, text);
  if (config?.compilerOptions?.noUnusedLocals) return `${file}: sets noUnusedLocals`;
  const parents = [config?.extends ?? []].flat();
  return parents.some((parent) => posix.basename(String(parent)) === 'tsconfig.unused.json') ? `${file}: extends a tsconfig.unused.json` : null;
}

test('noUnusedLocals is set only in the check-only tsconfig.unused.json files', () => {
  const configs = filesUnder('.', /^tsconfig.*\.json$/).filter((file) => !file.startsWith('docs/'));
  assert.ok(configs.some((file) => file.endsWith('/tsconfig.unused.json')), 'no tsconfig.unused.json was found; the walk is broken');
  const scripts = packageFiles.flatMap((file) => Object.entries(JSON.parse(read(file)).scripts ?? {})
    .filter(([, command]) => /--noUnusedLocals\b/.test(command)).map(([name]) => `${file}: script ${name} passes --noUnusedLocals`));
  assert.deepEqual([...configs.map((file) => unusedFlagProblem(file, read(file))).filter(Boolean), ...scripts], [],
    'Builds and typechecks must not fail on an unused local. Keep the flag in <package>/tsconfig.unused.json, which only'
    + ' `npm run check:unused` reads (scripts/check-unused.mjs), and do not extend that file from a tsconfig a build reads.');

  assert.equal(unusedFlagProblem('a/tsconfig.json', '{ "compilerOptions": { "strict": true, "noUnusedLocals": true } }'), 'a/tsconfig.json: sets noUnusedLocals');
  assert.equal(unusedFlagProblem('a/tsconfig.build.json', '{ "extends": "./tsconfig.unused.json" }'), 'a/tsconfig.build.json: extends a tsconfig.unused.json');
  assert.equal(unusedFlagProblem('a/tsconfig.unused.json', '{ "compilerOptions": { "noUnusedLocals": true } }'), null);
  assert.equal(unusedFlagProblem('a/tsconfig.json', '{ // comment\n "extends": "./tsconfig.base.json", "compilerOptions": { "noUnusedLocals": false } }'), null);
});

/** `<buildinfo>: <config>, <config>` for each incremental cache file that more than one tsconfig writes. */
function sharedBuildInfo(configFiles) {
  const writers = new Map();
  for (const file of configFiles) {
    const parsed = ts.getParsedCommandLineOfConfigFile(file, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} });
    const buildInfo = parsed && ts.isIncrementalCompilation(parsed.options) ? ts.getTsBuildInfoEmitOutputFilePath(parsed.options) : null;
    if (buildInfo) writers.set(buildInfo, [...(writers.get(buildInfo) ?? []), file]);
  }
  return [...writers].filter(([, files]) => files.length > 1).map(([buildInfo, files]) => `${buildInfo}: ${files.join(', ')}`);
}

test('each incremental tsconfig keeps its own .tsbuildinfo', () => {
  const configs = filesUnder('.', /^tsconfig.*\.json$/).filter((file) => !file.startsWith('docs/'));
  assert.deepEqual(sharedBuildInfo(configs.map((file) => join(root, file))), [],
    'A tsconfig that extends an incremental one inherits its tsBuildInfoFile, which is resolved against the parent:'
    + ' both checks then overwrite one cache and each recheck starts from nothing. Set "tsBuildInfoFile" in the child.');

  const dir = mkdtempSync(join(tmpdir(), 'tsbuildinfo-'));
  try {
    writeFileSync(join(dir, 'tsconfig.json'), '{ "compilerOptions": { "incremental": true, "tsBuildInfoFile": "./.a.tsbuildinfo" }, "files": [] }');
    writeFileSync(join(dir, 'tsconfig.child.json'), '{ "extends": "./tsconfig.json", "files": [] }');
    writeFileSync(join(dir, 'tsconfig.own.json'), '{ "extends": "./tsconfig.json", "compilerOptions": { "tsBuildInfoFile": "./.b.tsbuildinfo" }, "files": [] }');
    const [base, child, own] = ['tsconfig.json', 'tsconfig.child.json', 'tsconfig.own.json'].map((name) => join(dir, name));
    assert.deepEqual(sharedBuildInfo([base, child]), [`${join(dir, '.a.tsbuildinfo')}: ${base}, ${child}`]);
    assert.deepEqual(sharedBuildInfo([base, own]), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Flags Node accepts in a shell (NODE_OPTIONS=--experimental-sqlite, a
// --require preload) can make Electron refuse to start, so every launch clears
// the variable for the Electron process.
const ELECTRON_BIN = /(?:^|\/)electron\/cli\.js$|\.bin\/electron(?:\.cmd)?$|electron\/dist\/electron/;
const PROCESS_STARTERS = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']);
const HOW_TO_CLEAR = "Start Electron with env: { ...process.env, NODE_OPTIONS: '' } (after any spread), as scripts/run-electron-smoke.mjs does;"
  + ' in a shell script write NODE_OPTIONS= before the electron command.';

/** Electron launches of a JavaScript or TypeScript module: `{ at: '<file>:<line>', clears }` each. */
function electronLaunches(file, text) {
  if (!/electron/i.test(text)) return [];
  const source = parse(file, text);
  const consts = new Map();
  const binaries = new Set();
  const playwright = new Set();
  /** The string literals under a node as one path: path.join(root, 'node_modules', 'electron', 'cli.js') reads node_modules/electron/cli.js. */
  const pathText = (node) => {
    const parts = [];
    const visit = (child) => {
      if (ts.isStringLiteralLike(child)) parts.push(child.text);
      else ts.forEachChild(child, visit);
    };
    visit(node);
    return parts.join('/');
  };
  const requiresElectron = (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require'
    && node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0]) && node.arguments[0].text === 'electron';
  const collect = (node) => {
    if (ts.isImportDeclaration(node) && node.importClause) {
      const from = node.moduleSpecifier.text;
      const named = node.importClause.namedBindings;
      // In plain Node the electron module is the path of its binary.
      if (from === 'electron' && node.importClause.name) binaries.add(node.importClause.name.text);
      if (/^(?:@playwright\/test|playwright(?:-core)?)$/.test(from) && named && ts.isNamedImports(named)) {
        for (const element of named.elements) if ((element.propertyName ?? element.name).text === '_electron') playwright.add(element.name.text);
      }
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      consts.set(node.name.text, node.initializer);
      if (requiresElectron(node.initializer) || ELECTRON_BIN.test(pathText(node.initializer))) binaries.add(node.name.text);
    }
    ts.forEachChild(node, collect);
  };
  collect(source);

  const namesBinary = (node) => {
    let found = requiresElectron(node) || (ts.isIdentifier(node) && binaries.has(node.text)) || (ts.isStringLiteralLike(node) && ELECTRON_BIN.test(node.text));
    if (!found) ts.forEachChild(node, (child) => { found ||= namesBinary(child); });
    return found;
  };
  const resolved = (node) => (ts.isIdentifier(node) && consts.has(node.text) ? consts.get(node.text) : node);
  const named = (literal, name) => literal.properties.findLast((property) => property.name
    && (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) && property.name.text === name);
  const clearsNodeOptions = (call) => call.arguments.map(resolved).filter(ts.isObjectLiteralExpression).some((options) => {
    const property = named(options, 'env');
    const env = property && resolved(ts.isShorthandPropertyAssignment(property) ? property.name : property.initializer);
    if (!env || !ts.isObjectLiteralExpression(env)) return false;
    const cleared = named(env, 'NODE_OPTIONS');
    // A spread after it would put the inherited value back.
    return Boolean(cleared) && ts.isPropertyAssignment(cleared) && ts.isStringLiteralLike(cleared.initializer) && cleared.initializer.text === ''
      && !env.properties.slice(env.properties.indexOf(cleared) + 1).some(ts.isSpreadAssignment);
  });

  const launches = [];
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
      const viaPlaywright = name === 'launch' && ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && playwright.has(callee.expression.text);
      if (viaPlaywright || (PROCESS_STARTERS.has(name) && node.arguments.some(namesBinary))) launches.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (binaries.size && !launches.length) {
    return [{ at: `${file}:1 names the Electron binary, but no spawn or launch call was found; start it with child_process directly`, clears: false }];
  }
  return launches.map((call) => ({ at: `${file}:${lineOf(source, call)}`, clears: clearsNodeOptions(call) }));
}

/** Lines of a shell script that run the Electron binary; `clears` when `NODE_OPTIONS=` stands in front of that command. */
function shellElectronLaunches(file, text) {
  return text.split('\n').flatMap((line, index) => {
    const binary = /(?:\.bin\/electron|electron\/cli\.js)(?![\w.-])/.exec(line);
    if (!binary || /^\s*#/.test(line)) return [];
    const command = line.slice(0, binary.index).split(/&&|\|\||[;|(]/).pop();
    return [{ at: `${file}:${index + 1}`, clears: /(?:^|\s)NODE_OPTIONS=(?:''|"")?\s/.test(command) }];
  });
}
const kept = (launches) => launches.filter((launch) => !launch.clears).map((launch) => launch.at);

test('every script that launches Electron clears NODE_OPTIONS for it', () => {
  const files = ['scripts', 'e2e'].flatMap((directory) => filesUnder(directory, /\.(?:[cm]?[jt]s|tsx|sh)$/));
  const launches = files.flatMap((file) => (file.endsWith('.sh') ? shellElectronLaunches : electronLaunches)(file, read(file)));
  assert.deepEqual(kept(launches), [], `These launch Electron with the shell's NODE_OPTIONS. ${HOW_TO_CLEAR}`);
  // The launchers of today, one of each kind: if the scan stops seeing them it passes without checking anything.
  for (const launcher of ['scripts/run-electron-smoke.mjs', 'scripts/bench-startup.sh', 'e2e/fixtures/overlayDesktop.ts']) {
    assert.ok(launches.some((launch) => launch.at.startsWith(`${launcher}:`)), `the scan no longer sees the Electron launch in ${launcher}; teach it the new form`);
  }
});

test('the launcher scan flags a launch that keeps NODE_OPTIONS and passes one that clears it', () => {
  const header = "import { spawn } from 'node:child_process';\nconst electronCli = path.join(root, 'node_modules', 'electron', 'cli.js');\n";
  const scan = (code) => kept(electronLaunches('launch.mjs', header + code));
  assert.deepEqual(scan("spawn(process.execPath, [electronCli, script], { cwd: root, stdio: 'inherit' });"), ['launch.mjs:3']);
  assert.deepEqual(scan('spawn(process.execPath, [electronCli, script], { env: { ...process.env, ELECTRON_DEV: "1" } });'), ['launch.mjs:3']);
  assert.deepEqual(scan("spawn(process.execPath, [electronCli], { env: { NODE_OPTIONS: '', ...process.env } });"), ['launch.mjs:3']);
  assert.deepEqual(scan("spawn(require('electron'), ['.'], { env: process.env });"), ['launch.mjs:3']);
  assert.deepEqual(scan('await run(process.execPath, [electronCli, script]);').length, 1);
  assert.deepEqual(scan("spawn(process.execPath, [electronCli, script], { env: { ...process.env, NODE_OPTIONS: '' } });\nspawn('git', ['status']);"), []);
  assert.deepEqual(scan("const env = { ...process.env, NODE_OPTIONS: \"\", ELECTRON_DEV: '1' };\nspawn(process.execPath, [electronCli], { env });"), []);

  const playwright = "import { _electron as electron } from '@playwright/test';\n";
  assert.deepEqual(kept(electronLaunches('fixture.ts', `${playwright}const app = await electron.launch({ args: [main] });`)), ['fixture.ts:2']);
  assert.deepEqual(electronLaunches('fixture.ts', `${playwright}const app = await electron.launch({ args: [main], env: { ...process.env, NODE_OPTIONS: '' } });`),
    [{ at: 'fixture.ts:2', clears: true }]);
  assert.deepEqual(electronLaunches('inside.cjs', "const { app, BrowserWindow } = require('electron');\napp.whenReady();"), []);

  assert.deepEqual(kept(shellElectronLaunches('bench.sh', [
    '# ./node_modules/.bin/electron is started below',
    '"npx wait-on $URL && NODE_OPTIONS= ELECTRON_DEV=1 ./node_modules/.bin/electron electron/dist/main.js"',
    'NODE_OPTIONS= npx wait-on $URL && ./node_modules/.bin/electron electron/dist/main.js',
    'ELECTRON_DEV=1 ./node_modules/.bin/electron .',
    'npm run electron:build-main',
  ].join('\n'))), ['bench.sh:3', 'bench.sh:4']);
});
