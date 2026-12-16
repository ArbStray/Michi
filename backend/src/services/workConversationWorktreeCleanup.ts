/**
 * Cleanup of work conversations' worktrees (workConversationWorktree.ts): a pass
 * removes the worktree of a conversation that is deleted, archived or has done no
 * work for INACTIVE_WORKTREE_DAYS, and a folder under `<data>/worktrees` no
 * conversation owns, only when nothing in it could be lost:
 *
 * - no edit to a tracked file and no untracked file that is not ignored (ignored
 *   files such as node_modules or .env go with the worktree);
 * - on its own branch (not a detached HEAD, not another branch than the one it was
 *   made on), and every commit of that branch is on another branch, a tag or a remote;
 * - no turn, live session or recent session open holds the conversation, and no
 *   process (a terminal's shell, a runtime, an editor) works in the folder.
 *
 * Anything else keeps the worktree; the reason goes to the row (kept_reason,
 * checked_at) and, when it changes, to the log. No notice: cleanup is invisible.
 * `git worktree remove` runs without --force, so git refuses a worktree with
 * changes even when one appeared after the check. The branch goes with the
 * worktree only while it still points at the commit the check saw; it had no
 * commit of its own. The row stays, so a conversation that comes back (restored
 * from the trash, unarchived, written to again) gets its worktree again
 * (ensureWorkConversationCwd).
 *
 * Desktop only; server.ts runs a pass 10 minutes after boot, then hourly.
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { agentSpawnEnv } from '../agents/agentSpawnEnv';
import { getMichiDataDir } from './dataDir';
import { openDbOrNull } from './db';
import { log } from './logger';
import {
  defaultWorktreeGit, SAFE_NODE_ID, withWorkConversationLock, workConversationOpenedAt, type WorktreeGitRunner,
} from './workConversationWorktree';

/**
 * Days without work after which a live conversation's worktree goes. Ember auto-settles
 * a thread after 3 inactive days and deletes old logs at 14; Michi has no settled state,
 * so the inactivity alone counts, and two weeks keeps a paused piece of work (a holiday)
 * checked out. Only a worktree with nothing to lose goes, and the next message makes it again.
 */
export const INACTIVE_WORKTREE_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A session that asked for the folder this recently may be opening in it. */
const RECENTLY_OPENED_MS = 10 * 60_000;

export type WorktreeCleanupCause = 'deleted' | 'archived' | 'inactive' | 'orphan';

export type WorktreeKeptReason =
  | 'in_use'                 // a turn, live session or session opening holds the conversation
  | 'process_in_folder'      // a process works in the folder
  | 'process_check_failed'   // the processes' folders could not be read
  | 'uncommitted_changes'    // a tracked file is edited, staged or in conflict
  | 'untracked_files'        // a file git does not track and does not ignore
  | 'unpushed_commits'       // a commit no other branch, tag or remote has
  | 'detached_head'
  | 'branch_changed'         // on another branch than the one it was made on
  | 'unusual_branch'         // a branch name the reachability check cannot name safely
  | 'not_a_worktree'         // not a git worktree of its own, or of another repository
  | 'git_failed';            // git could not check or refused to remove it

export interface WorktreeCleanupEntry {
  path: string;
  nodeId: string;
  cause: WorktreeCleanupCause;
}

export interface WorktreeCleanupResult {
  removed: Array<WorktreeCleanupEntry & { branchDeleted: boolean }>;
  kept: Array<WorktreeCleanupEntry & { reason: WorktreeKeptReason; detail?: string }>;
}

export interface WorkConversationWorktreeCleanupDeps {
  /** A turn, its runtime cleanup, an idle compaction or a queued self-turn holds the conversation (chatHub.isBusy). */
  conversationBusy: (nodeId: string) => boolean;
  /** A live runtime session of the conversation, whose process works in its folder. */
  hasLiveSession: (nodeId: string) => boolean;
  /** The folders this user's processes work in; throws when they cannot be read. */
  processCwds?: () => Promise<string[]>;
  /** The backend is shutting down: the pass stops before the next worktree. */
  stopped?: () => boolean;
  dataDir?: () => string;
  git?: WorktreeGitRunner;
  now?: () => number;
  inactiveDays?: number;
  pause?: () => Promise<void>;
}

interface CandidateRow {
  node_id: string;
  worktree_path: string;
  branch: string;
  repository_root: string;
  deleted: number;
  archived: number;
  last_active_at: number;
}

interface Candidate extends WorktreeCleanupEntry {
  /** The recorded worktree; null for an orphan folder. */
  row: CandidateRow | null;
}

type Inspection =
  | { safe: true; gitCwd: string; branch: string; tip: string }
  | { safe: false; reason: WorktreeKeptReason; detail?: string }
  | { safe: 'empty' };

class Kept extends Error {
  constructor(readonly reason: WorktreeKeptReason, readonly detail?: string) { super(reason); }
}

const nextTick = () => new Promise<void>((resolve) => { setImmediate(resolve); });

function within(folder: string, root: string): boolean {
  return folder === root || folder.startsWith(root.endsWith(path.sep) ? root : `${root}${path.sep}`);
}

/** The folders this user's processes work in: /proc on Linux, lsof on macOS; none elsewhere (git refuses a folder in use on Windows). */
export async function listProcessCwds(): Promise<string[]> {
  if (process.platform === 'linux') {
    const cwds: string[] = [];
    for (const pid of await fs.promises.readdir('/proc')) {
      if (!/^\d+$/.test(pid)) continue;
      // Another user's process, or one that exited: not readable, not ours.
      const cwd = await fs.promises.readlink(`/proc/${pid}/cwd`).catch(() => null);
      if (cwd) cwds.push(cwd);
    }
    return cwds;
  }
  if (process.platform === 'darwin') {
    const uid = process.getuid?.();
    const output = await new Promise<string>((resolve, reject) => {
      execFile('lsof', ['-n', '-P', '-w', '-a', '-d', 'cwd', ...(uid === undefined ? [] : ['-u', String(uid)]), '-Fn'],
        { env: agentSpawnEnv(), timeout: 15_000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', windowsHide: true, shell: false }, (error, stdout) => {
          // lsof exits 1 when it lists nothing for a filter; what it printed still holds.
          if (error && !stdout) { reject(error); return; }
          resolve(String(stdout));
        });
    });
    return output.split('\n').filter((line) => line.startsWith('n')).map((line) => line.slice(1));
  }
  return [];
}

const CANDIDATES_SQL = `
  SELECT w.node_id, w.worktree_path, w.branch, w.repository_root,
         (n.id IS NULL OR n.deleted_at IS NOT NULL OR n.purged_at IS NOT NULL) AS deleted,
         (t.archived_at IS NOT NULL) AS archived,
         MAX(w.created_at, COALESCE(n.last_completed_at, 0),
             COALESCE((SELECT MAX(m.created_at) FROM messages m WHERE m.node_id = w.node_id), 0)) AS last_active_at
    FROM work_conversation_worktrees w
    LEFT JOIN nodes n ON n.id = w.node_id
    LEFT JOIN trees t ON t.id = n.tree_id
   WHERE w.removed_at IS NULL`;

export function createWorkConversationWorktreeCleanup(deps: WorkConversationWorktreeCleanupDeps) {
  const git = deps.git ?? defaultWorktreeGit;
  const dataDir = deps.dataDir ?? getMichiDataDir;
  const now = deps.now ?? Date.now;
  const pause = deps.pause ?? nextTick;
  const processCwds = deps.processCwds ?? listProcessCwds;
  const inactiveMs = (deps.inactiveDays ?? INACTIVE_WORKTREE_DAYS) * DAY_MS;
  /** The reason last logged for each folder, so an hourly pass logs a kept worktree once. */
  const lastLogged = new Map<string, string>();

  function causeOf(row: CandidateRow): WorktreeCleanupCause | null {
    if (row.deleted) return 'deleted';
    if (row.archived) return 'archived';
    return row.last_active_at < now() - inactiveMs ? 'inactive' : null;
  }

  function candidates(root: string): Candidate[] {
    const db = openDbOrNull();
    if (!db) return [];
    const rows = db.prepare(CANDIDATES_SQL).all() as unknown as CandidateRow[];
    const owned = new Set((db.prepare('SELECT node_id FROM work_conversation_worktrees').all() as Array<{ node_id: string }>).map((row) => row.node_id));
    const due: Candidate[] = [];
    for (const row of rows) {
      const cause = causeOf(row);
      // A worktree that is gone already is workConversationCwd's to report.
      if (cause && fs.existsSync(row.worktree_path)) due.push({ path: row.worktree_path, nodeId: row.node_id, cause, row });
    }
    let names: string[] = [];
    try { names = fs.readdirSync(root); } catch { /* no worktree made yet */ }
    for (const name of names) {
      if (!SAFE_NODE_ID.test(name) || owned.has(name)) continue;
      const folder = path.join(root, name);
      if (due.some((candidate) => candidate.path === folder)) continue;
      due.push({ path: folder, nodeId: name, cause: 'orphan', row: null });
    }
    return due;
  }

  /** The candidate as the database has it now, under the node's lock: null once it is not due any more. */
  function current(candidate: Candidate): Candidate | null {
    const db = openDbOrNull();
    if (!db) return null;
    const row = db.prepare(`${CANDIDATES_SQL} AND w.node_id = ?`).get(candidate.nodeId) as unknown as CandidateRow | undefined;
    if (!candidate.row) {
      // A start records its worktree after git made it: an orphan only while no row names it.
      const owned = db.prepare('SELECT 1 FROM work_conversation_worktrees WHERE node_id = ?').get(candidate.nodeId);
      return owned ? null : candidate;
    }
    const cause = row ? causeOf(row) : null;
    return row && cause && row.worktree_path === candidate.path ? { ...candidate, cause, row } : null;
  }

  async function out(cwd: string, args: readonly string[]): Promise<string> {
    return (await git(cwd, args)).trim();
  }

  function heldBy(candidate: Candidate): boolean {
    const opened = workConversationOpenedAt(candidate.nodeId);
    return deps.conversationBusy(candidate.nodeId) || deps.hasLiveSession(candidate.nodeId)
      || (opened !== undefined && now() - opened < RECENTLY_OPENED_MS);
  }

  async function inspect(candidate: Candidate, cwds: string[] | Error): Promise<Inspection> {
    const folder = candidate.path;
    const stat = fs.lstatSync(folder, { throwIfNoEntry: false });
    if (!stat?.isDirectory()) return { safe: false, reason: 'not_a_worktree' };
    // A worktree's .git is a file naming its admin folder; anything else is not Michi's to remove.
    if (!fs.lstatSync(path.join(folder, '.git'), { throwIfNoEntry: false })?.isFile()) {
      // An empty folder no conversation owns (a start that stopped half way) just goes.
      return !candidate.row && fs.readdirSync(folder).length === 0 ? { safe: 'empty' } : { safe: false, reason: 'not_a_worktree' };
    }
    if (heldBy(candidate)) return { safe: false, reason: 'in_use' };
    if (cwds instanceof Error) return { safe: false, reason: 'process_check_failed', detail: cwds.message };
    const real = fs.realpathSync(folder);
    if (cwds.some((cwd) => within(cwd, real) || within(cwd, folder))) return { safe: false, reason: 'process_in_folder' };
    try {
      if (fs.realpathSync(await out(folder, ['rev-parse', '--show-toplevel'])) !== real) throw new Kept('not_a_worktree');
      const commonDir = async (cwd: string) => fs.realpathSync(path.resolve(cwd, await out(cwd, ['rev-parse', '--git-common-dir'])));
      const gitCwd = await commonDir(folder);
      if (candidate.row && await commonDir(candidate.row.repository_root).catch(() => null) !== gitCwd) {
        throw new Kept('not_a_worktree', 'not a worktree of the repository it was made from');
      }
      const status = (await git(folder, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none']))
        .split('\0').filter(Boolean);
      if (status.some((entry) => !entry.startsWith('?? '))) throw new Kept('uncommitted_changes');
      if (status.length > 0) throw new Kept('untracked_files');
      const head = await out(folder, ['symbolic-ref', '-q', 'HEAD']).catch(() => '');
      if (!head.startsWith('refs/heads/')) throw new Kept('detached_head');
      const branch = head.slice('refs/heads/'.length);
      if (candidate.row && branch !== candidate.row.branch) throw new Kept('branch_changed', branch);
      // --exclude takes a glob: a name with glob characters could leave out other branches.
      if (/[*?[\]\\]/.test(branch)) throw new Kept('unusual_branch', branch);
      const tip = await out(folder, ['rev-parse', '--verify', 'HEAD^{commit}']);
      const own = await out(folder, ['rev-list', '--max-count=1', tip, '--not', `--exclude=${branch}`, '--branches', '--tags', '--remotes']);
      if (own) throw new Kept('unpushed_commits', own);
      return { safe: true, gitCwd, branch, tip };
    } catch (error) {
      if (error instanceof Kept) return { safe: false, reason: error.reason, ...(error.detail ? { detail: error.detail } : {}) };
      return { safe: false, reason: 'git_failed', detail: error instanceof Error ? error.message : String(error) };
    }
  }

  async function remove(candidate: Candidate, found: Extract<Inspection, { safe: true }>): Promise<boolean> {
    // Without --force: git refuses a worktree with changes or untracked files, even ones made since the check.
    await git(found.gitCwd, ['worktree', 'remove', candidate.path]);
    // Only while the branch is where the check saw it; no hook of the repository runs as the backend.
    const noHooks = path.join(dataDir(), 'worktrees', '.no-hooks');
    return git(found.gitCwd, ['-c', `core.hooksPath=${noHooks}`, 'update-ref', '-d', `refs/heads/${found.branch}`, found.tip])
      .then(() => true, () => false);
  }

  function record(candidate: Candidate, values: { removedAt?: number; baseCommit?: string; reason?: string | null }): void {
    if (!candidate.row) return;
    const db = openDbOrNull();
    if (!db) return;
    if (values.removedAt !== undefined) {
      db.prepare('UPDATE work_conversation_worktrees SET removed_at = ?, base_commit = ?, kept_reason = NULL, checked_at = ? WHERE node_id = ?')
        .run(values.removedAt, values.baseCommit!, values.removedAt, candidate.nodeId);
    } else {
      db.prepare('UPDATE work_conversation_worktrees SET kept_reason = ?, checked_at = ? WHERE node_id = ?')
        .run(values.reason ?? null, now(), candidate.nodeId);
    }
  }

  async function sweep(): Promise<WorktreeCleanupResult> {
    const result: WorktreeCleanupResult = { removed: [], kept: [] };
    const root = path.join(dataDir(), 'worktrees');
    const due = candidates(root);
    if (due.length === 0) return result;
    const cwds = await processCwds().catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));
    for (const listed of due) {
      if (deps.stopped?.()) break;
      await withWorkConversationLock(listed.nodeId, async () => {
        const candidate = current(listed);
        if (!candidate) return;
        const entry: WorktreeCleanupEntry = { path: candidate.path, nodeId: candidate.nodeId, cause: candidate.cause };
        const keep = (reason: WorktreeKeptReason, detail?: string) => {
          result.kept.push({ ...entry, reason, ...(detail ? { detail } : {}) });
          record(candidate, { reason });
          const key = `${reason}:${detail ?? ''}`;
          if (lastLogged.get(candidate.path) === key) return;
          lastLogged.set(candidate.path, key);
          log.info('workspace', 'work conversation worktree kept', { ...entry, reason, ...(detail ? { detail: detail.slice(0, 500) } : {}) });
        };
        const found = await inspect(candidate, cwds);
        if (found.safe === 'empty') {
          fs.rmdirSync(candidate.path);
          return;
        }
        if (!found.safe) { keep(found.reason, found.detail); return; }
        // A session that asked for the folder while git ran.
        if (heldBy(candidate)) { keep('in_use'); return; }
        try {
          const branchDeleted = await remove(candidate, found);
          record(candidate, { removedAt: now(), baseCommit: found.tip });
          lastLogged.delete(candidate.path);
          result.removed.push({ ...entry, branchDeleted });
          log.info('workspace', 'work conversation worktree removed', { ...entry, branch: found.branch, branchDeleted });
        } catch (error) {
          keep('git_failed', error instanceof Error ? error.message : String(error));
        }
      }).catch((error: unknown) => {
        log.warn('workspace', 'work conversation worktree cleanup failed', {
          path: listed.path, nodeId: listed.nodeId, error: error instanceof Error ? error.message : String(error),
        });
      });
      await pause();
    }
    return result;
  }

  return { sweep };
}
