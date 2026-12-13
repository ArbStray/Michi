import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// A Codex Agent Run on Linux runs commands behind a network proxy that refuses local addresses, so a test
// that starts its own server on 127.0.0.1 cannot reach it unless scripts/loopbackNoProxy.cjs ran first
// (see that file). The backend, runtime, Vitest and Playwright entry points load it. This checks the root
// package.json test scripts that run files with node: a file that starts a server, itself or through a
// relative import, needs the preload on its node command or its own import of it.
// Entries in the baseline are the scripts that ran without it when the check was added; it only shrinks.

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const BASELINE = 'scripts/loopback-preload-baseline.txt';
const PRELOAD = 'loopbackNoProxy.cjs';
const STARTS_SERVER = /\bcreateServer\s*\(|\.listen\s*\(/;
const RELATIVE_IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|\)\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g;

/** The node commands of a package.json script: the files each runs and the modules it preloads. */
function nodeCommands(command) {
  return command.split(/&&|\|\||;/).map((part) => part.trim().split(/\s+/)).filter(([bin]) => bin === 'node').map((words) => {
    const preloads = [];
    const files = [];
    for (let index = 1; index < words.length; index += 1) {
      const word = words[index];
      if (word === '--require' || word === '-r' || word === '--import') preloads.push(words[index += 1]);
      else if (/^--(?:require|import)=/.test(word)) preloads.push(word.slice(word.indexOf('=') + 1));
      else if (!word.startsWith('-')) files.push(word);
    }
    return { preloads, files };
  });
}

/** Whether file, or a module it imports by relative path, matches pattern; read returns a file's text or null. */
function reaches(file, pattern, read, seen = new Set()) {
  if (seen.has(file)) return false;
  seen.add(file);
  const text = read(file);
  if (text === null) return false;
  if (pattern.test(text)) return true;
  return [...text.matchAll(RELATIVE_IMPORT)].some(([, specifier]) => reaches(join(dirname(file), specifier), pattern, read, seen));
}

/** `script<TAB>file` for each file a test script runs that starts a server without the loopback preload. */
function missingPreloads(scripts, read) {
  const missing = [];
  for (const [name, command] of Object.entries(scripts)) {
    if (!/^test(?::|$)/.test(name)) continue;
    for (const { preloads, files } of nodeCommands(command)) {
      if (preloads.some((preload) => preload.endsWith(PRELOAD) || reaches(preload, /loopbackNoProxy\.cjs/, read))) continue;
      for (const file of files) {
        if (reaches(file, STARTS_SERVER, read) && !reaches(file, /loopbackNoProxy\.cjs/, read)) missing.push(`${name}\t${file}`);
      }
    }
  }
  return missing.sort();
}

/** What to print for violations outside the baseline and for baseline entries that no longer occur. */
function compareWithBaseline(missing, baseline) {
  const added = missing.filter((entry) => !baseline.includes(entry)).map((entry) => {
    const [script, file] = entry.split('\t');
    return `${file} starts a local server and package.json "${script}" runs it without ${PRELOAD}. `
      + `Fix: add --require ./scripts/${PRELOAD} to that node command, or import './${PRELOAD}' at the top of the file.`;
  });
  const stale = baseline.filter((entry) => !missing.includes(entry)).map((entry) => {
    const [script, file] = entry.split('\t');
    return `${BASELINE} still lists "${script}" ${file}, which now has the preload or no longer runs. Fix: delete that line.`;
  });
  return [...added, ...stale];
}

function readFromRoot(file) {
  const path = resolve(root, file);
  // A word that is not a file (a smoke test's name) or leaves the checkout is not a test file.
  if (relative(root, path).startsWith('..') || !existsSync(path)) return null;
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

const SAMPLES = {
  'scripts/server.test.mjs': "import { createServer } from 'node:http';\ncreateServer().listen(0);\n",
  'scripts/uses-harness.test.mjs': "import { start } from './lib/harness.mjs';\nstart();\n",
  'scripts/lib/harness.mjs': 'export const start = () => server.listen(0);\n',
  'scripts/pure.test.mjs': "import assert from 'node:assert';\nassert.ok(true);\n",
  'scripts/imports-preload.test.mjs': "import './loopbackNoProxy.cjs';\nimport { createServer } from 'node:http';\ncreateServer().listen(0);\n",
  'test/helpers/preload.cjs': "require('../../scripts/loopbackNoProxy.cjs');\n",
};
const readSample = (file) => SAMPLES[join(file)] ?? null;

test('splits a script into its node commands, their preloads and their files', () => {
  assert.deepEqual(nodeCommands('npm run build && node --require ./a.cjs -r b.cjs --import=./c.mjs --test --test-timeout=1 x.test.mjs y.test.mjs && node run.mjs tray'), [
    { preloads: ['./a.cjs', 'b.cjs', './c.mjs'], files: ['x.test.mjs', 'y.test.mjs'] },
    { preloads: [], files: ['run.mjs', 'tray'] },
  ]);
});

test('flags a test script whose file starts a server, directly or through an import, without the preload', () => {
  assert.deepEqual(missingPreloads({
    'test:bad': 'node --test scripts/server.test.mjs scripts/pure.test.mjs scripts/uses-harness.test.mjs',
    'test:standalone': 'npm run build && node scripts/server.test.mjs tray',
    build: 'node scripts/server.test.mjs',
  }, readSample), ['test:bad\tscripts/server.test.mjs', 'test:bad\tscripts/uses-harness.test.mjs', 'test:standalone\tscripts/server.test.mjs']);
});

test('passes a preloaded command, a preload that loads it, and a file that imports it itself', () => {
  assert.deepEqual(missingPreloads({
    'test:preloaded': 'node --require ./scripts/loopbackNoProxy.cjs --test scripts/server.test.mjs',
    'test:through-helper': 'node --require ts-node/register --require ./test/helpers/preload.cjs --test scripts/uses-harness.test.mjs',
    'test:imports': 'node --test scripts/imports-preload.test.mjs',
    'test:pure': 'node --test scripts/pure.test.mjs',
  }, readSample), []);
});

test('a new violation and a baseline entry that no longer occurs both fail, each with its fix', () => {
  assert.deepEqual(compareWithBaseline(['test:a\tscripts/a.test.mjs', 'test:b\tscripts/b.test.mjs'], ['test:a\tscripts/a.test.mjs']), [
    'scripts/b.test.mjs starts a local server and package.json "test:b" runs it without loopbackNoProxy.cjs. '
      + "Fix: add --require ./scripts/loopbackNoProxy.cjs to that node command, or import './loopbackNoProxy.cjs' at the top of the file.",
  ]);
  assert.deepEqual(compareWithBaseline([], ['test:a\tscripts/a.test.mjs']), [
    'scripts/loopback-preload-baseline.txt still lists "test:a" scripts/a.test.mjs, which now has the preload or no longer runs. Fix: delete that line.',
  ]);
  assert.deepEqual(compareWithBaseline(['test:a\tscripts/a.test.mjs'], ['test:a\tscripts/a.test.mjs']), []);
});

test('A182: root test scripts that start a local server load loopbackNoProxy.cjs, apart from the shrinking baseline', () => {
  const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const baseline = readFileSync(join(root, BASELINE), 'utf8').split('\n').filter((line) => line && !line.startsWith('#'));
  assert.deepEqual(compareWithBaseline(missingPreloads(scripts, readFromRoot), baseline), []);
});
