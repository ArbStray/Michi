'use strict';
// Checks that a test command in this checkout tests this checkout, cheap enough (a few milliseconds) to run
// before every test command. Required by the test entry points (backend/test/helpers/isolateUserDirs.cjs,
// runtime/test/helpers/goldenWriteGuard.cjs, frontend/vitest.config.mts, scripts/requireE2ePort.cjs for
// e2e/playwright.config.ts) and by scripts/preflight.mjs, worktree-setup.mjs and kill-stale-dev.mjs.
// A *Problem function returns null, or one or two lines: what is wrong, where, and the command that fixes it.
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const MARKER = '.michi-linked-worktree';
// Set once a process has passed, so the test files and children it starts do not check again.
const PASSED = 'MICHI_TEST_GUARDS_PASSED';
const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const LISTED = 3;

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

// Node's directory lookup: the first node_modules/<name> in fromDir or an ancestor.
function findPackageDir(fromDir, name) {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name);
    if (fs.existsSync(candidate)) return candidate;
    if (path.dirname(dir) === dir) return null;
  }
}

// [directory ('' is the root), its package.json] for the root package and each of its workspaces.
function manifests(root) {
  const rootManifest = readJson(path.join(root, 'package.json')) ?? {};
  const all = [['', rootManifest]];
  for (const dir of rootManifest.workspaces ?? []) {
    const manifest = readJson(path.join(root, dir, 'package.json'));
    if (manifest) all.push([dir, manifest]);
  }
  return all;
}

// Package name -> workspace directory, for the root package.json's workspaces.
function workspacePackages(root, all = manifests(root)) {
  return new Map(all.slice(1).filter(([, manifest]) => manifest.name).map(([dir, manifest]) => [manifest.name, dir]));
}

// [directory, workspace package its package.json declares] for the root package and every workspace.
function workspaceDependencies(root) {
  const all = manifests(root);
  const packages = workspacePackages(root, all);
  const edges = [];
  for (const [from, manifest] of all) {
    const declared = new Set(DEPENDENCY_FIELDS.flatMap((field) => Object.keys(manifest[field] ?? {})));
    for (const name of packages.keys()) if (declared.has(name)) edges.push([from, name]);
  }
  return edges;
}

// Every workspace package, looked up from each directory whose package.json declares it, must be this
// checkout's own source: otherwise tests and tsc there exercise another checkout's code.
function checkResolution(root, fromDirs) {
  const edges = workspaceDependencies(root).filter(([from]) => !fromDirs || fromDirs.includes(from));
  if (edges.length === 0) return [`${path.join(root, 'package.json')} declares no workspace package to check`];
  const realRoot = fs.realpathSync(root);
  const failures = [];
  for (const [from, name] of edges) {
    const where = from ? `${from}/` : 'the checkout root';
    const found = findPackageDir(path.join(root, from), name);
    if (!found) {
      failures.push(`${name} does not resolve from ${where} (node_modules missing?)`);
      continue;
    }
    const real = fs.realpathSync(found);
    if (!isInside(realRoot, real)) failures.push(`${name} from ${where} resolves to ${real}, outside this checkout`);
  }
  return failures;
}

function readMarker(root) {
  const file = path.join(root, MARKER);
  return fs.existsSync(file) ? readJson(file) ?? {} : null;
}

// The main checkout a worktree at root belongs to, read from the marker or from git's link file
// (.git holds "gitdir: <main>/.git/worktrees/<name>"); null when root is not a worktree.
function mainCheckoutOf(root) {
  const marker = readMarker(root);
  if (marker?.main) return marker.main;
  try {
    const gitFile = path.join(root, '.git');
    if (!fs.lstatSync(gitFile).isFile()) return marker ? '<main checkout>' : null;
    const gitDir = /^gitdir: (.+)$/m.exec(fs.readFileSync(gitFile, 'utf8'))?.[1].trim() ?? '';
    return /^(.+)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/.exec(gitDir)?.[1] ?? '<main checkout>';
  } catch {
    return marker ? '<main checkout>' : null;
  }
}

// The command that gives the checkout at root its dependencies: links for a worktree, an install otherwise.
function setupRecipe(root) {
  const main = mainCheckoutOf(root);
  return main
    ? `node scripts/worktree-setup.mjs ${root} --main ${main}  (never npm install in a worktree)`
    : `npm install  (in ${root})`;
}

function listed(items) {
  return items.length > LISTED ? `${items.slice(0, LISTED).join(', ')} and ${items.length - LISTED} more` : items.join(', ');
}

function unlinkedProblem(root) {
  const failures = checkResolution(root);
  if (failures.length === 0) return null;
  const more = failures.length > 1 ? ` (and ${failures.length - 1} more)` : '';
  return `Dependencies of ${root} are not set up: ${failures[0]}${more}.\nFix: ${setupRecipe(root)}`;
}

// In a worktree set up by worktree-setup.mjs every package under node_modules is a link into the main
// checkout, apart from tool caches (dot entries) and scope directories that hold links. A real package
// means something was installed here; npm runs a root preinstall only after it has written, so this
// is found afterwards. Returns the real entries, relative to root.
function installedInLinkedWorktree(root) {
  if (!readMarker(root)) return [];
  const real = [];
  const scan = (dir, scoped) => {
    let entries;
    try {
      if (fs.lstatSync(dir).isSymbolicLink()) return;
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
      if (!scoped && entry.name.startsWith('@') && entry.isDirectory()) scan(path.join(dir, entry.name), true);
      else real.push(path.relative(root, path.join(dir, entry.name)));
    }
  };
  for (const dir of ['', ...workspacePackages(root).values()]) scan(path.join(root, dir, 'node_modules'), false);
  return real.sort();
}

function installedProblem(root) {
  const real = installedInLinkedWorktree(root);
  if (real.length === 0) return null;
  const main = mainCheckoutOf(root);
  const dirs = [...new Set(real.map((entry) => entry.slice(0, entry.indexOf('node_modules') + 'node_modules'.length)))];
  return `Packages were installed in this linked worktree: ${listed(real)} ${real.length > 1 ? 'are' : 'is'} real, not `
    + `a link into ${main}. Tests here are untrustworthy, and the install may have written into ${main}.\n`
    + `Fix: rm -r ${dirs.join(' ')}; ${setupRecipe(root)}; then npm run preflight in ${main}`;
}

function mtimeOf(file) {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

// TypeScript sources under dir, and every file and directory there with its mtime: a removed or renamed
// file moves its directory's.
function walkSources(dir, found = { sources: [], entries: [] }) {
  found.entries.push([dir, mtimeOf(dir) ?? 0]);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) walkSources(file, found);
    else {
      found.entries.push([file, mtimeOf(file) ?? 0]);
      if (/\.[cm]?tsx?$/.test(entry.name)) found.sources.push(file);
    }
  }
  return found;
}

// Source file -> the content hash tsc recorded for it at the last build (shared/dist/.tsbuildinfo), or null
// when the file is missing or is not in the shape TypeScript 5 writes.
function builtVersions(buildInfoFile, srcDir) {
  const info = readJson(buildInfoFile);
  if (!Array.isArray(info?.fileNames) || !Array.isArray(info.fileInfos)) return null;
  const versions = new Map();
  info.fileNames.forEach((name, index) => {
    const file = path.resolve(path.dirname(buildInfoFile), name);
    const fileInfo = info.fileInfos[index];
    const version = typeof fileInfo === 'string' ? fileInfo : fileInfo?.version;
    if (isInside(srcDir, file) && typeof version === 'string') versions.set(file, version);
  });
  return versions.size > 0 ? versions : null;
}

// tsc records the sha256 of the text it read, without a byte order mark.
function sourceVersion(file) {
  return createHash('sha256').update(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')).digest('hex');
}

// Backend, runtime and review tests load michi-shared from shared/dist (shared/package.json main), so
// a build older than shared/src tests old code without a message. Timestamps alone would misfire: shared
// builds incrementally, and tsc rewrites nothing when a checkout or stash only moved them. So when
// something under shared/src is newer than the build, the sources are compared with the hashes tsc recorded.
function sharedBuildProblem(root = ROOT) {
  const srcDir = path.join(root, 'shared', 'src');
  const distDir = path.join(root, 'shared', 'dist');
  const fix = `Fix: npm run shared:build  (in ${root})`;
  const built = mtimeOf(path.join(distDir, 'index.js'));
  if (built === null) return `shared/dist/index.js is missing: tests load michi-shared from shared/dist.\n${fix}`;
  const buildInfoFile = path.join(distDir, '.tsbuildinfo');
  const builtAt = Math.max(built, mtimeOf(buildInfoFile) ?? 0);
  if (!fs.existsSync(srcDir)) return null;
  const { sources, entries } = walkSources(srcDir);
  const newer = entries.filter(([, mtime]) => mtime > builtAt).map(([file]) => file);
  if (newer.length === 0) return null;
  const versions = builtVersions(buildInfoFile, srcDir);
  const rel = (file) => path.relative(root, file);
  if (!versions) {
    return `shared/dist is older than ${listed(newer.map(rel))}, and ${rel(buildInfoFile)} cannot say whether they changed.\n`
      + `${fix}; if this repeats, delete shared/dist first`;
  }
  // A file older than the build has the text tsc read; only newer ones and ones tsc never saw can differ.
  const moved = new Set(newer);
  const changed = sources.filter((file) => !versions.has(file) || (moved.has(file) && versions.get(file) !== sourceVersion(file)));
  const removed = [...versions.keys()].filter((file) => !fs.existsSync(file));
  if (changed.length + removed.length === 0) return null;
  return `shared/dist is stale: ${listed([...changed.map(rel), ...removed.map((file) => `${rel(file)} (removed)`)])} `
    + `changed after the last build, so tests would load the old michi-shared.\n${fix}`;
}

// Without E2E_PORT, e2e/playwright.config.ts uses port 3001, the main checkout's dev server port: a worktree's run
// would stop at that server (devServerOwner), or hold the port the main checkout's `npm run dev` needs.
function e2ePortProblem(env = process.env, root = ROOT) {
  if (env.E2E_PORT || env.MICHI_E2E_PORT || !readMarker(root)) return null;
  return `E2E_PORT is not set in this linked worktree (${root}): port 3001 belongs to the main checkout's dev server.\n`
    + 'Fix: set an unused port, e.g. E2E_PORT=3101 npm run test:e2e -- e2e/specs/<name>.spec.ts';
}

// Which checkout a dev server serves: frontend/vite.config.mts answers it at CHECKOUT_PATH, and
// e2e/playwright.config.ts reuses a running server only when the answer is its own. A hash of the real path,
// so the answer does not show the path.
const CHECKOUT_PATH = '/__michi_checkout';

function checkoutId(root = ROOT) {
  return createHash('sha256').update(fs.realpathSync(root)).digest('hex').slice(0, 16);
}

// Prints `answer:` and the body for any HTTP response, nothing when no server answers.
const OWNER_PROBE = "fetch(process.argv[1], { signal: AbortSignal.timeout(2000) })"
  + ".then(async (r) => process.stdout.write('answer:' + (r.ok ? await r.text() : r.status)), () => {})";

// 'none' when nothing answers at baseUrl, 'own' when the server there serves this checkout, and 'other' for
// any other server: another checkout's, or a dev server started before CHECKOUT_PATH existed.
function devServerOwner(baseUrl, root = ROOT) {
  const probe = spawnSync(process.execPath, ['-e', OWNER_PROBE, `${baseUrl}${CHECKOUT_PATH}`], { encoding: 'utf8', timeout: 5000 });
  if (!probe.stdout) return 'none';
  return probe.stdout === `answer:${checkoutId(root)}` ? 'own' : 'other';
}

function checkoutProblem(root = ROOT) {
  return unlinkedProblem(root) ?? installedProblem(root);
}

// For a test entry point: stops the process with the problem and its fix before any test loads a module.
function guardTests({ root = ROOT, sharedBuild = false, env = process.env } = {}) {
  const withShared = `${root}+shared`;
  if (env[PASSED] === withShared || (!sharedBuild && env[PASSED] === root)) return;
  const problem = checkoutProblem(root) ?? (sharedBuild ? sharedBuildProblem(root) : null);
  if (problem) {
    console.error(`\n${problem}\n`);
    process.exit(1);
  }
  env[PASSED] = sharedBuild ? withShared : root;
}

module.exports = {
  CHECKOUT_PATH,
  MARKER,
  PASSED,
  checkResolution,
  checkoutId,
  checkoutProblem,
  devServerOwner,
  e2ePortProblem,
  guardTests,
  installedProblem,
  readMarker,
  setupRecipe,
  sharedBuildProblem,
  unlinkedProblem,
  workspacePackages,
};
