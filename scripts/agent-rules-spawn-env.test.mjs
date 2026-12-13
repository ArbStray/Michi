import assert from 'node:assert/strict';
import test from 'node:test';
import { assertRatchet, keyed, lineOf, parse, productSources, read, snippet, ts } from './lib/agent-rules.mjs';

// A process Michi starts says which environment it gets. Left out, or given
// process.env, the child inherits the backend's own variables: MICHI_DATA_DIR,
// the remote token, PORT, cloud secrets, a production NODE_ENV. An agent (or a
// test it runs) would then act on them as the live backend. The baseline is
// the allowlist of today's sites that run a fixed tool (git, ssh, the tunnel,
// credential helpers, version probes); it only shrinks.

const BASELINE = 'scripts/agent-rules-spawn-env.baseline.json';
const SOURCE_DIRS = ['backend/src', 'runtime/src'];
const CHILD_PROCESS = /^(?:node:)?child_process$/;
const SPAWNERS = new Set(['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']);
/** Michi's own wrapper around spawn (runtime/src/core/processTree.ts), by name wherever it is imported. */
const WRAPPERS = new Set(['spawnAgentProcess']);
const FIX = 'Pass an env built for the child: agentSpawnEnv() (backend/src/agents/agentSpawnEnv.ts) for an agent CLI, a shell or a tool an agent drives,'
  + ' cloudSubprocessEnv(ownerUserId) in cloud mode; a fixed tool (git, ssh) takes agentSpawnEnv() too.\nIn runtime/src take it from the host (the spawnEnv option).'
  + ' Do not pass process.env or a copy of it, and do not leave env out.';

const unwrap = (node) => {
  let current = node;
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isNonNullExpression(current) || ts.isAwaitExpression(current)) current = current.expression;
  return current;
};
const isProcessEnv = (node) => ts.isPropertyAccessExpression(node) && node.name.text === 'env'
  && ts.isIdentifier(node.expression) && node.expression.text === 'process';
const copiesProcessEnv = (node) => ts.isObjectLiteralExpression(node)
  && node.properties.some((property) => ts.isSpreadAssignment(property) && isProcessEnv(unwrap(property.expression)));
/** `require('child_process')` or `import('child_process')`. */
const loadsChildProcess = (node) => ts.isCallExpression(node) && node.arguments.length === 1
  && ts.isStringLiteralLike(node.arguments[0]) && CHILD_PROCESS.test(node.arguments[0].text)
  && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'));
const calleeName = (call) => {
  const callee = unwrap(call.expression);
  return ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : '';
};

/** Spawn sites of a module whose child inherits or is handed the backend's environment. */
function inheritedEnvSpawns(file, text) {
  if (!/child_process|spawnAgentProcess/.test(text)) return [];
  const source = parse(file, text);
  const spawners = new Set(WRAPPERS);
  const namespaces = new Set();
  const consts = new Map();
  const helpers = new Map();

  const isPromisified = (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'promisify'
    && node.arguments.length === 1 && isSpawner(node.arguments[0]);
  /** Whether `node` names a function that starts a process. */
  const isSpawner = (node) => {
    const callee = unwrap(node);
    if (ts.isIdentifier(callee)) return spawners.has(callee.text);
    if (isPromisified(callee)) return true;
    if (!ts.isPropertyAccessExpression(callee) || !SPAWNERS.has(callee.name.text)) return false;
    const owner = unwrap(callee.expression);
    return (ts.isIdentifier(owner) && namespaces.has(owner.text)) || loadsChildProcess(owner);
  };
  // Names first: imports, `const { execFile } = require(...)`, `promisify(execFile)`, local constants and helpers.
  const collect = (node) => {
    if (ts.isImportDeclaration(node) && CHILD_PROCESS.test(node.moduleSpecifier.text) && node.importClause && !node.importClause.isTypeOnly) {
      const { name, namedBindings } = node.importClause;
      if (name) namespaces.add(name.text);
      if (namedBindings && ts.isNamespaceImport(namedBindings)) namespaces.add(namedBindings.name.text);
      if (namedBindings && ts.isNamedImports(namedBindings)) {
        for (const element of namedBindings.elements) {
          if (!element.isTypeOnly && SPAWNERS.has((element.propertyName ?? element.name).text)) spawners.add(element.name.text);
        }
      }
    } else if (ts.isVariableDeclaration(node) && node.initializer) {
      const init = unwrap(node.initializer);
      if (ts.isIdentifier(node.name)) {
        consts.set(node.name.text, init);
        if (loadsChildProcess(init)) namespaces.add(node.name.text);
        if (isPromisified(init)) spawners.add(node.name.text);
      } else if (ts.isObjectBindingPattern(node.name) && loadsChildProcess(init)) {
        for (const element of node.name.elements) {
          const imported = element.propertyName ?? element.name;
          if (ts.isIdentifier(imported) && ts.isIdentifier(element.name) && SPAWNERS.has(imported.text)) spawners.add(element.name.text);
        }
      }
    } else if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      const result = node.body.statements.find(ts.isReturnStatement)?.expression;
      if (result) helpers.set(node.name.text, unwrap(result));
    }
    ts.forEachChild(node, collect);
  };
  collect(source);

  /** One step: a local `const` stands for its initializer, a call of a local function for what it returns. */
  const resolved = (node) => {
    const value = unwrap(node);
    if (ts.isIdentifier(value) && consts.has(value.text)) return consts.get(value.text);
    if (ts.isCallExpression(value) && ts.isIdentifier(value.expression) && helpers.has(value.expression.text)) return helpers.get(value.expression.text);
    return value;
  };
  /** The `env` values an options literal can set, also through `...(cond ? { env } : {})`; `opaque` when a spread hides the rest. */
  const envValues = (literal) => {
    const values = [];
    let opaque = false;
    const collectFrom = (node) => {
      const value = unwrap(node);
      if (ts.isConditionalExpression(value)) {
        collectFrom(value.whenTrue);
        collectFrom(value.whenFalse);
      } else if (!ts.isObjectLiteralExpression(value)) {
        opaque = true;
      } else {
        for (const property of value.properties) {
          if (ts.isSpreadAssignment(property)) collectFrom(property.expression);
          else if (property.name && ts.isIdentifier(property.name) && property.name.text === 'env') {
            values.push(ts.isShorthandPropertyAssignment(property) ? property.name : property.initializer);
          }
        }
      }
    };
    collectFrom(literal);
    return { values, opaque };
  };
  /** Why an options argument leaves the child the backend's environment, or null. */
  const problem = (options) => {
    if (!options) return 'omits env';
    const literal = resolved(options);
    // A parameter or a built value: the caller chose the env.
    if (!ts.isObjectLiteralExpression(literal)) return null;
    const { values, opaque } = envValues(literal);
    if (!values.length) return opaque ? null : 'omits env';
    const given = values.map(resolved);
    if (given.some(isProcessEnv)) return 'passes process.env';
    return given.some(copiesProcessEnv) ? 'passes a copy of process.env' : null;
  };

  const found = [];
  const visit = (node) => {
    if (ts.isCallExpression(node) && isSpawner(node.expression)) {
      // Options follow the command and its argument array; a callback may follow them.
      const options = node.arguments.slice(1).find((argument) => {
        const value = resolved(argument);
        if (ts.isArrayLiteralExpression(value) || ts.isFunctionLike(value) || ts.isStringLiteralLike(value)) return false;
        // The second argument is the argument array unless it is an object, or the call is exec(command, options).
        return ts.isObjectLiteralExpression(value) || argument !== node.arguments[1] || /^exec(?:Sync)?$/.test(calleeName(node));
      });
      const why = problem(options);
      if (why) {
        const command = node.arguments[0] ? snippet(source, node.arguments[0], 60) : '';
        found.push({ file, line: lineOf(source, node), text: `${snippet(source, node.expression, 60)}(${command}) ${why}` });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test('processes started by backend and runtime code do not inherit the backend environment', () => {
  const findings = keyed(productSources(SOURCE_DIRS).flatMap((file) => inheritedEnvSpawns(file, read(file))));
  assertRatchet({ baselineFile: BASELINE, findings, fix: FIX });
});

test('the scan flags an omitted env, process.env and a copy of it, and passes an env built for the child', () => {
  const lines = (code) => inheritedEnvSpawns('example.ts', code.join('\n')).map((finding) => `${finding.line} ${finding.text.replace(/^.*\) /, '')}`);
  const header = [
    "import { spawn, execFile as run, execSync, type ChildProcess } from 'node:child_process';",
    "import * as cp from 'child_process';",
    "import { promisify } from 'node:util';",
    "import { spawnAgentProcess } from '../core/processTree';",
    'const pexec = promisify(run);',
  ];
  assert.deepEqual(lines([...header,
    "spawn('kiro-cli', ['acp']);",
    "spawn('kiro-cli', ['acp'], { cwd });",
    "spawn('claude', args, { cwd, env: process.env });",
    "spawnAgentProcess(binary, args, { env: { ...process.env, FORCE_COLOR: '0' } });",
    "await pexec('git', ['status'], { cwd, timeout: 5000 });",
    "execSync('codex --version', { encoding: 'utf8' });",
    "cp.execFileSync('git', ['rev-parse', 'HEAD']);",
    "const { execFile } = await import('child_process'); execFile('ssh', ['-V'], () => done());",
    "promisify(require('child_process').execFile)('npm', ['--version'], { timeout: 1 });",
    'const env = process.env; spawn(command, args, { env });',
    "const options = { stdio: 'pipe' }; cp.fork(script, [], options);",
    'function tunnelEnv(bin: string) { return { ...process.env, TUNNEL: bin }; }',
    'spawn(binary, args, { detached: true, env: tunnelEnv(binary) });',
    "run('git', args, { cwd, ...(env ? { env: { ...process.env, ...env } } : {}) }, done);",
  ]), ['6 omits env', '7 omits env', '8 passes process.env', '9 passes a copy of process.env', '10 omits env', '11 omits env',
    '12 omits env', '13 omits env', '14 omits env', '15 passes process.env', '16 omits env',
    '18 passes a copy of process.env', '19 passes a copy of process.env']);

  assert.deepEqual(lines([...header,
    "// spawn('kiro-cli', ['acp']) without env is what this rule forbids",
    "const text = \"spawn('kiro-cli', ['acp'])\";",
    "spawn('kiro-cli', ['acp'], { cwd, env: agentSpawnEnv() });",
    "spawnAgentProcess(binary, args, { env: { ...agentSpawnEnv(), FORCE_COLOR: '0' } });",
    'spawnAgentProcess(spawn.command, spawn.args, { cwd: spawn.cwd, env: spawn.env });',
    'const env = cloudSubprocessEnv(ownerUserId); cp.spawn(command, args, { env });',
    "await pexec('git', ['status'], { cwd, env: gitEnv() });",
    'function start(command: string, args: string[], options: SpawnOptions) { return spawn(command, args, options); }',
    'spawn(command, args, { ...options, stdio: "pipe" });',
    'pty.spawn(shell, [], { cwd });',
    "worker.exec('SELECT 1');",
  ]), []);
});

test('a module that only imports child_process types has no spawn sites', () => {
  const code = "import type { ChildProcess } from 'node:child_process';\nexport function spawn(name: string) { return name; }\nspawn('x');";
  assert.deepEqual(inheritedEnvSpawns('types.ts', code), []);
});
