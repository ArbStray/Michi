#!/usr/bin/env node
// Builds a remote backend checkout: packages, then shared, the backend and the
// frontend. `michi update` clones a new checkout for every revision and builds
// it while the running backend keeps serving, so this build is on the update's
// critical path.
//
// MICHI_REUSE_FROM names the checkout the update replaces (bin/michi
// remote_update and buildRemoteUpdateScript both set it). When that checkout
// was built from the same inputs, its work still holds:
//   - the same package-lock.json: its node_modules are hard-linked, not installed
//   - the same sources for a part: its build output is copied, not rebuilt
// Everything that differs is built from source as usual. Without
// MICHI_REUSE_FROM (a first install) nothing is reused.

import { execFileSync, spawn } from 'node:child_process';
import {
  copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REUSE_FROM_ENV = 'MICHI_REUSE_FROM';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Where npm can nest packages: the root and every workspace that has packages of its own.
const MODULE_DIRS = ['.', 'backend', 'shared', 'runtime', 'frontend', 'review'];

/** The tree hash git records for `path` at HEAD, or null outside a git checkout. */
function sourceTree(root, dir) {
  try {
    return execFileSync('git', ['rev-parse', `HEAD:${dir}`], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim() || null;
  } catch { return null; }
}

/** Every directory's sources in `root` match `from`, which is a git checkout at
 *  the revision it was built from. A checkout that is not one rebuilds. */
export function sameSources(from, root, dirs) {
  return dirs.every((dir) => {
    const theirs = sourceTree(from, dir);
    return !!theirs && theirs === sourceTree(root, dir);
  });
}

/** Links every file of `src` into `dst`: only directories and entries are made,
 *  so a package tree is reused without copying its files. Reads through a link
 *  touch the same file, which is why a linked tree is never installed into (see
 *  reusePlan). Copies a file only where a hard link is impossible, such as
 *  across devices. */
export function linkTree(src, dst) {
  const stat = lstatSync(src);
  if (stat.isSymbolicLink()) {
    mkdirSync(dirname(dst), { recursive: true });
    symlinkSync(readlinkSync(src), dst);
    return;
  }
  if (stat.isDirectory()) {
    mkdirSync(dst, { recursive: true });
    for (const name of readdirSync(src)) linkTree(join(src, name), join(dst, name));
    return;
  }
  mkdirSync(dirname(dst), { recursive: true });
  try { linkSync(src, dst); } catch { copyFileSync(src, dst); }
}

/**
 * What each step of the build can reuse from `from`. Pure: it reads the two
 * checkouts and runs no build.
 */
export function reusePlan({ root = ROOT, from } = {}) {
  const reuse = from && existsSync(from) ? from : null;
  // Installing over a linked tree would write through the links into the
  // checkout that is still serving, so packages are linked only when the same
  // ones are already installed. npm rewrites the lockfile it installed from, so
  // the committed lockfile is what names the installed packages.
  const sameLockfile = !!reuse && !!sourceTree(reuse, 'package-lock.json') && sourceTree(reuse, 'package-lock.json') === sourceTree(root, 'package-lock.json');
  const linked = sameLockfile && existsSync(join(reuse, 'node_modules'));
  const unchanged = (dirs) => !!reuse && linked && sameSources(reuse, root, dirs);
  return {
    from: reuse,
    linkModules: linked,
    shared: unchanged(['shared']) && existsSync(join(reuse, 'shared/dist')),
    frontend: unchanged(['frontend', 'shared', 'review']) && existsSync(join(reuse, 'frontend/build')),
    // The backend's typecheck reads shared's declarations and its packages, so
    // it is skipped only when those and the backend sources are all the same.
    typecheck: unchanged(['backend', 'runtime', 'shared', 'review']),
  };
}

/** Runs a command to completion with its output where ours goes. */
function run(command, args, cwd, env = process.env) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd, env, stdio: 'inherit' });
    child.on('error', fail);
    child.on('exit', (code, signal) => done({ command: args.join(' '), code, signal }));
  });
}

function requireOk(results) {
  const bad = results.find((result) => result.code !== 0 || result.signal);
  if (bad) throw new Error(`remote-setup: ${bad.command} failed (${bad.signal ?? `exit ${bad.code}`})`);
}

/** The bin `name` that `pkg` installs, resolved from the frontend's packages as npm runs it. */
function tool(root, pkg, name) {
  const from = createRequire(join(root, 'frontend', 'package.json'));
  const dir = dirname(from.resolve(`${pkg}/package.json`));
  const bin = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).bin;
  return join(dir, typeof bin === 'string' ? bin : bin[name]);
}

function copyDirectory(src, dst) {
  rmSync(dst, { recursive: true, force: true });
  mkdirSync(dst, { recursive: true });
  for (const name of readdirSync(src)) copyEntry(join(src, name), join(dst, name));
}
function copyEntry(src, dst) {
  const stat = lstatSync(src);
  if (stat.isSymbolicLink()) symlinkSync(readlinkSync(src), dst);
  else if (stat.isDirectory()) copyDirectory(src, dst);
  else copyFileSync(src, dst);
}

export async function remoteSetup({ root = ROOT, env = process.env, log = console.log } = {}) {
  const plan = reusePlan({ root, from: env[REUSE_FROM_ENV] });

  if (plan.linkModules) {
    log(`remote-setup: reusing packages from ${plan.from}`);
    for (const dir of MODULE_DIRS) {
      const from = join(plan.from, dir, 'node_modules');
      const to = join(root, dir, 'node_modules');
      if (!existsSync(from) || existsSync(to)) continue;
      linkTree(from, to);
    }
  } else {
    requireOk([await run('npm', ['run', 'remote:install'], root, env)]);
  }

  // Resolved from the packages just put in place: a fresh checkout has none yet.
  const tsc = tool(root, 'typescript', 'tsc');

  // The backend's typecheck and bundle read shared's declarations, so shared is
  // built first. The frontend reads shared's sources directly and does not need
  // it, but the build ends with its slowest step either way.
  if (plan.shared) {
    log(`remote-setup: reusing shared's build from ${plan.from}`);
    copyDirectory(join(plan.from, 'shared/dist'), join(root, 'shared/dist'));
  } else {
    requireOk([await run(process.execPath, [tsc, '-b', 'tsconfig.json'], join(root, 'shared'), env)]);
  }

  const steps = [];
  if (plan.frontend) {
    log(`remote-setup: reusing the frontend build from ${plan.from}`);
    copyDirectory(join(plan.from, 'frontend/build'), join(root, 'frontend/build'));
  } else {
    steps.push(run(process.execPath, [tool(root, 'vite', 'vite'), 'build'], join(root, 'frontend'), env));
  }
  if (plan.typecheck) log('remote-setup: backend sources unchanged; keeping their typecheck');
  else steps.push(run(process.execPath, [tsc, '--noEmit'], join(root, 'backend'), env));
  // The bundle carries this checkout's revision, so it is always rebuilt.
  steps.push(run(process.execPath, ['scripts/build.mjs'], join(root, 'backend'), env));
  requireOk(await Promise.all(steps));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  remoteSetup().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
