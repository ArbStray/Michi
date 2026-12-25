/**
 * A worktree Michi makes (an Agent Run's lease, a work conversation's own
 * worktree) is a bare git checkout: no node_modules, so the agent's lint,
 * typecheck and tests cannot start. A repository that ships
 * `scripts/worktree-setup.mjs` says how its worktrees get their dependencies;
 * Michi runs it once the worktree exists, as a developer would by hand.
 *
 * A setup that is missing or fails leaves the worktree as git made it: the
 * work still starts, and the repository's own checks name the fix.
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { agentSpawnEnv } from '../agents/agentSpawnEnv';
import { log } from './logger';

const WORKTREE_SETUP_SCRIPT = path.join('scripts', 'worktree-setup.mjs');
const SETUP_TIMEOUT_MS = 60_000;

export async function setUpWorktreeDependencies(worktreePath: string): Promise<void> {
  const script = path.join(worktreePath, WORKTREE_SETUP_SCRIPT);
  if (!fs.existsSync(script)) return;
  const started = Date.now();
  try {
    await new Promise<void>((resolve, reject) => {
      execFile(process.execPath, [script, worktreePath], {
        cwd: worktreePath,
        timeout: SETUP_TIMEOUT_MS,
        windowsHide: true,
        env: { ...agentSpawnEnv(), ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
      }, (error, _stdout, stderr) => {
        if (error) reject(new Error(`${error.message}${stderr ? `: ${String(stderr).slice(0, 2_000)}` : ''}`));
        else resolve();
      });
    });
    log.info('workspace', 'worktree dependencies linked', { worktreePath, ms: Date.now() - started });
  } catch (error) {
    log.warn('workspace', 'worktree dependencies not linked; the worktree stays as git made it', {
      worktreePath, error: error instanceof Error ? error.message : String(error),
    });
  }
}
