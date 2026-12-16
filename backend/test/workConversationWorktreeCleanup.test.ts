/**
 * Cleanup of work conversations' worktrees (services/workConversationWorktreeCleanup.ts):
 * a deleted, archived or two-week idle conversation's worktree, and a folder under
 * <data>/worktrees no conversation owns, go only when nothing in them could be
 * lost; every other one stays with a reason on its row. A branch goes only with no
 * commit of its own. A conversation that comes back gets its worktree again
 * (ensureWorkConversationCwd), and a session asking for the folder while a check
 * runs waits for it. Temp MICHI_DATA_DIR and temp git repositories per test.
 */

// Must stay first: agentConfig would otherwise persist test settings to ~/.michi/config.json.
import './isolatedConfigDir';
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime';
import type { AgentRuntime, AgentSession, NewAgentSessionOptions } from '../src/agents/types';
import { registerRuntime } from '../src/agents/registry';
import { clearAllSessions } from '../src/agents/sessionRegistry';
import { updateAgentConfig } from '../src/services/agentConfig';
import { LOCAL_AGENT_OWNER_ID } from '../src/services/agentOwner';
import { ChatManager } from '../src/services/chatManager';
import { closeDb, getDb, initDb } from '../src/services/db';
import { saveNode, saveTree, saveWorkspace } from '../src/services/dbRepository';
import { shutdownDbWorker } from '../src/services/dbWorkerClient';
import {
  defaultWorktreeGit, ensureWorkConversationCwd, workConversationCwd, workConversationWorktrees, type WorktreeGitRunner,
} from '../src/services/workConversationWorktree';
import {
  createWorkConversationWorktreeCleanup, INACTIVE_WORKTREE_DAYS, listProcessCwds, type WorkConversationWorktreeCleanupDeps,
} from '../src/services/workConversationWorktreeCleanup';

const GIT_ID = ['-c', 'user.name=Michi Test', '-c', 'user.email=test@example.invalid', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false'];
const DAY_MS = 24 * 60 * 60 * 1000;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', [...GIT_ID, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** A repository on `main` with one commit; node_modules/ is ignored. */
function makeRepo(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'README.md'), 'committed\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\n.env\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'init');
  return fs.realpathSync(dir);
}

let captured: Array<NewAgentSessionOptions & { runtimeId: string }> = [];
const runtime: AgentRuntime = {
  descriptor: UNKNOWN_RUNTIME_DESCRIPTOR,
  id: 'claude', label: 'claude',
  capabilities: {
    modes: false, permissions: true, models: false, providerModels: false,
    reasoning: false, supportedReasoningLevels: [], apiKeys: false,
    warmSessions: false, saveContext: false, spawnBranches: false, nativeResume: false,
  },
  async warm() {},
  async newSession(options) {
    captured.push({ ...options, runtimeId: 'claude' });
    return {
      id: options.sessionId!, runtimeId: 'claude', currentModelId: null, getHistory: () => [],
      getPendingAssistant: () => undefined, async *send() {}, async cancel() {},
    } as AgentSession;
  },
  async releaseSession() {},
  async shutdown() {},
};
registerRuntime(runtime);

let tmpDir: string;
let dataDir: string;
let repo: string;

function seedChat(id: string): void {
  saveTree({ id: `t-${id}`, workspace_id: 'ws-git', root_node_id: id, last_active_at: 1, created_at: 1 });
  saveNode({ id, workspace_id: 'ws-git', tree_id: `t-${id}`, kind: 'chat', title: `Title ${id}`, status: 'idle',
    minimized: 0, spawned_by_agent: 0, runtime_id: 'claude', created_at: 1 });
}

async function workConversation(id: string) {
  seedChat(id);
  const worktree = await workConversationWorktrees.prepare({ nodeId: id, workspaceCwd: repo, title: `Work ${id}` });
  assert.ok(worktree);
  return worktree;
}

function rowOf(id: string) {
  return getDb().prepare('SELECT removed_at, kept_reason, checked_at, base_commit FROM work_conversation_worktrees WHERE node_id = ?').get(id) as
    { removed_at: number | null; kept_reason: string | null; checked_at: number | null; base_commit: string } | undefined;
}

function branchExists(branch: string): boolean {
  return git(repo, 'branch', '--list', branch) !== '';
}

function softDelete(id: string): void {
  getDb().prepare('UPDATE nodes SET deleted_at = ? WHERE id = ?').run(Date.now(), id);
}

function cleanup(overrides: Partial<WorkConversationWorktreeCleanupDeps> = {}) {
  return createWorkConversationWorktreeCleanup({
    conversationBusy: () => false,
    hasLiveSession: () => false,
    processCwds: async () => [],
    pause: async () => {},
    ...overrides,
  });
}

describe('work conversation worktree cleanup', () => {
  beforeEach(() => {
    tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'michi-worktree-cleanup-')));
    dataDir = path.join(tmpDir, 'data');
    fs.mkdirSync(dataDir);
    process.env.MICHI_DATA_DIR = dataDir;
    delete process.env.MICHI_CLOUD;
    closeDb();
    initDb();
    captured = [];
    clearAllSessions();
    updateAgentConfig({ runtime: 'claude', modelByRuntime: { claude: 'claude-model' } });
    repo = makeRepo(path.join(tmpDir, 'repo'));
    saveWorkspace({ id: 'ws-git', name: 'Project', cwd: repo, created_at: 1, updated_at: 1, settings: null });
  });

  afterEach(async () => {
    clearAllSessions();
    await shutdownDbWorker();
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('a deleted conversation\'s clean worktree goes with its branch, ignored files and all; restored, it opens on a new worktree at the same commit', async () => {
    const worktree = await workConversation('n-deleted');
    fs.mkdirSync(path.join(worktree.worktreePath, 'node_modules'));
    fs.writeFileSync(path.join(worktree.worktreePath, 'node_modules', 'dep.js'), 'ignored\n');
    fs.writeFileSync(path.join(worktree.worktreePath, '.env'), 'SECRET=ignored\n');
    // The conversation's commit reached main: nothing on the branch is its own.
    fs.writeFileSync(path.join(worktree.worktreePath, 'work.txt'), 'done\n');
    git(worktree.worktreePath, 'add', 'work.txt');
    git(worktree.worktreePath, 'commit', '-q', '-m', 'work');
    const tip = git(worktree.worktreePath, 'rev-parse', 'HEAD');
    git(repo, 'merge', '-q', '--ff-only', worktree.branch);
    softDelete('n-deleted');

    const result = await cleanup().sweep();
    assert.deepEqual(result.removed, [{ path: worktree.worktreePath, nodeId: 'n-deleted', cause: 'deleted', branchDeleted: true }]);
    assert.deepEqual(result.kept, []);
    assert.equal(fs.existsSync(worktree.worktreePath), false);
    assert.equal(branchExists(worktree.branch), false);
    assert.equal(git(repo, 'worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree ')).length, 1);
    const row = rowOf('n-deleted')!;
    assert.ok(row.removed_at);
    assert.equal(row.base_commit, tip);
    // Not gone: parked, so nothing warns and the next session makes it again.
    assert.equal(workConversationCwd('n-deleted'), null);

    // Restored from the trash and opened again: the worktree comes back at the commit it was at.
    getDb().prepare('UPDATE nodes SET deleted_at = NULL WHERE id = ?').run('n-deleted');
    const manager = new ChatManager(undefined, tmpDir);
    await manager.ensureParentSession({ ownerUserId: LOCAL_AGENT_OWNER_ID, workspaceId: 'ws-git', nodeId: 'n-deleted' });
    assert.equal(captured.at(-1)?.cwd, worktree.sessionCwd);
    assert.equal(git(worktree.worktreePath, 'rev-parse', '--abbrev-ref', 'HEAD'), worktree.branch);
    assert.equal(git(worktree.worktreePath, 'rev-parse', 'HEAD'), tip);
    assert.equal(fs.readFileSync(path.join(worktree.worktreePath, 'work.txt'), 'utf8'), 'done\n');
    assert.equal(rowOf('n-deleted')!.removed_at, null);
    assert.equal(workConversationCwd('n-deleted'), worktree.sessionCwd);
  });

  test('anything that could be lost keeps the worktree and says why: edits, untracked files, commits only its branch has, a detached or switched HEAD', async () => {
    const edited = await workConversation('n-edited');
    fs.writeFileSync(path.join(edited.worktreePath, 'README.md'), 'edited\n');
    const staged = await workConversation('n-staged');
    fs.writeFileSync(path.join(staged.worktreePath, 'new.txt'), 'staged\n');
    git(staged.worktreePath, 'add', 'new.txt');
    const untracked = await workConversation('n-untracked');
    fs.writeFileSync(path.join(untracked.worktreePath, 'notes.md'), 'not ignored\n');
    const committed = await workConversation('n-committed');
    fs.writeFileSync(path.join(committed.worktreePath, 'work.txt'), 'only here\n');
    git(committed.worktreePath, 'add', 'work.txt');
    git(committed.worktreePath, 'commit', '-q', '-m', 'only on this branch');
    const detached = await workConversation('n-detached');
    git(detached.worktreePath, 'checkout', '-q', '--detach');
    const switched = await workConversation('n-switched');
    git(switched.worktreePath, 'checkout', '-q', '-b', 'someone-else');
    const ids = ['n-edited', 'n-staged', 'n-untracked', 'n-committed', 'n-detached', 'n-switched'];
    for (const id of ids) softDelete(id);

    const result = await cleanup().sweep();
    assert.deepEqual(result.removed, []);
    const reasons = Object.fromEntries(result.kept.map((kept) => [kept.nodeId, kept.reason]));
    assert.deepEqual(reasons, {
      'n-edited': 'uncommitted_changes', 'n-staged': 'uncommitted_changes', 'n-untracked': 'untracked_files',
      'n-committed': 'unpushed_commits', 'n-detached': 'detached_head', 'n-switched': 'branch_changed',
    });
    for (const id of ids) {
      assert.equal(rowOf(id)!.kept_reason, reasons[id], id);
      assert.ok(rowOf(id)!.checked_at, id);
      assert.equal(rowOf(id)!.removed_at, null, id);
    }
    for (const worktree of [edited, staged, untracked, committed, detached, switched]) {
      assert.ok(fs.existsSync(worktree.worktreePath), worktree.worktreePath);
      assert.ok(branchExists(worktree.branch), worktree.branch);
    }
    assert.equal(fs.readFileSync(path.join(untracked.worktreePath, 'notes.md'), 'utf8'), 'not ignored\n');

    // Once another branch has the commit, nothing is the branch's own any more.
    git(repo, 'branch', 'kept-copy', committed.branch);
    const again = await cleanup().sweep();
    assert.deepEqual(again.removed.map((removed) => removed.nodeId), ['n-committed']);
    assert.equal(branchExists(committed.branch), false);
    assert.equal(git(repo, 'rev-parse', 'kept-copy'), rowOf('n-committed')!.base_commit);
  });

  test('a turn, a live session, a session opening and a process in the folder keep it; processes that cannot be read keep every one', async () => {
    const worktree = await workConversation('n-busy');
    softDelete('n-busy');
    const kept = async (deps: Partial<WorkConversationWorktreeCleanupDeps>) => {
      const result = await cleanup(deps).sweep();
      assert.deepEqual(result.removed, []);
      return result.kept.map((entry) => entry.reason);
    };
    assert.deepEqual(await kept({ conversationBusy: (id) => id === 'n-busy' }), ['in_use']);
    assert.deepEqual(await kept({ hasLiveSession: (id) => id === 'n-busy' }), ['in_use']);
    assert.deepEqual(await kept({ processCwds: async () => [path.join(worktree.worktreePath, 'sub')] }), ['process_in_folder']);
    assert.deepEqual(await kept({ processCwds: async () => { throw new Error('lsof missing'); } }), ['process_check_failed']);
    // A folder beside it whose name starts the same is not inside it.
    assert.equal((await cleanup({ processCwds: async () => [`${worktree.worktreePath}-other`] }).sweep()).removed.length, 1);

    const opening = await workConversation('n-opening');
    softDelete('n-opening');
    assert.equal(await ensureWorkConversationCwd('n-opening'), opening.sessionCwd);
    assert.deepEqual(await kept({}), ['in_use']);
    const later = await cleanup({ now: () => Date.now() + 11 * 60_000 }).sweep();
    assert.deepEqual(later.removed.map((removed) => removed.nodeId), ['n-opening']);
  });

  test('a process working in the folder, as the machine lists it, keeps the worktree', { skip: !['linux', 'darwin'].includes(process.platform) }, async () => {
    const worktree = await workConversation('n-shell');
    softDelete('n-shell');
    const shell = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { cwd: worktree.worktreePath, stdio: 'ignore' });
    try {
      await new Promise((resolve) => shell.once('spawn', resolve));
      assert.ok((await listProcessCwds()).some((cwd) => cwd === worktree.worktreePath));
      const result = await createWorkConversationWorktreeCleanup({ conversationBusy: () => false, hasLiveSession: () => false }).sweep();
      assert.deepEqual(result.kept.map((entry) => entry.reason), ['process_in_folder']);
      assert.ok(fs.existsSync(worktree.worktreePath));
    } finally {
      shell.kill();
    }
  });

  test('archived and two-week idle conversations go; a conversation at work keeps its worktree and is not checked', async () => {
    const start = Date.now();
    const archived = await workConversation('n-archived');
    getDb().prepare('UPDATE trees SET archived_at = ? WHERE id = ?').run(start, 't-n-archived');
    const idle = await workConversation('n-idle');
    const working = await workConversation('n-working');
    const later = start + (INACTIVE_WORKTREE_DAYS + 1) * DAY_MS;
    getDb().prepare(`INSERT INTO messages (id, node_id, role, content, seq, created_at) VALUES
      ('m-idle', 'n-idle', 'user', 'old', 1, ?), ('m-working', 'n-working', 'user', 'new', 1, ?)`)
      .run(start, later - DAY_MS);

    const early = await cleanup().sweep();
    assert.deepEqual(early.removed.map((removed) => [removed.nodeId, removed.cause]), [['n-archived', 'archived']]);
    assert.ok(fs.existsSync(idle.worktreePath));

    const result = await cleanup({ now: () => later }).sweep();
    assert.deepEqual(result.removed.map((removed) => [removed.nodeId, removed.cause]), [['n-idle', 'inactive']]);
    assert.deepEqual(result.kept, []);
    assert.equal(fs.existsSync(archived.worktreePath), false);
    assert.equal(fs.existsSync(idle.worktreePath), false);
    assert.ok(fs.existsSync(working.worktreePath));
    assert.equal(rowOf('n-working')!.checked_at, null);

    // Written to again: the next session opens on the worktree, made again.
    assert.equal(await ensureWorkConversationCwd('n-idle'), idle.sessionCwd);
    assert.equal(git(idle.worktreePath, 'rev-parse', '--abbrev-ref', 'HEAD'), idle.branch);
  });

  test('folders no conversation owns: a clean worktree goes with its branch, one with its own commits stays, other folders stay, empty ones go', async () => {
    const gone = await workConversation('n-gone');
    const keeper = await workConversation('n-keeper');
    fs.writeFileSync(path.join(keeper.worktreePath, 'work.txt'), 'only here\n');
    git(keeper.worktreePath, 'add', 'work.txt');
    git(keeper.worktreePath, 'commit', '-q', '-m', 'only on this branch');
    // Deleting a node for good takes its row: what is left is a folder nobody owns.
    getDb().prepare("DELETE FROM nodes WHERE id IN ('n-gone', 'n-keeper')").run();
    const stray = path.join(dataDir, 'worktrees', 'n-stray');
    fs.mkdirSync(stray);
    fs.writeFileSync(path.join(stray, 'file.txt'), 'not a worktree\n');
    const empty = path.join(dataDir, 'worktrees', 'n-empty');
    fs.mkdirSync(empty);

    const result = await cleanup().sweep();
    assert.deepEqual(result.removed, [{ path: gone.worktreePath, nodeId: 'n-gone', cause: 'orphan', branchDeleted: true }]);
    assert.deepEqual(result.kept.map((entry) => [entry.nodeId, entry.reason]).sort(),
      [['n-keeper', 'unpushed_commits'], ['n-stray', 'not_a_worktree']]);
    assert.equal(branchExists(gone.branch), false);
    assert.ok(branchExists(keeper.branch));
    assert.ok(fs.existsSync(keeper.worktreePath));
    assert.equal(fs.readFileSync(path.join(stray, 'file.txt'), 'utf8'), 'not a worktree\n');
    assert.equal(fs.existsSync(empty), false);
  });

  test('git refusing the removal, or a branch that moved during it, keeps what it guards', async () => {
    const worktree = await workConversation('n-refused');
    softDelete('n-refused');
    const refusing: WorktreeGitRunner = (cwd, args) => args[0] === 'worktree' && args[1] === 'remove'
      ? Promise.reject(new Error('git worktree failed: contains modified or untracked files')) : defaultWorktreeGit(cwd, args);
    const refused = await cleanup({ git: refusing }).sweep();
    assert.deepEqual(refused.kept.map((entry) => entry.reason), ['git_failed']);
    assert.equal(rowOf('n-refused')!.kept_reason, 'git_failed');
    assert.equal(rowOf('n-refused')!.removed_at, null);
    assert.ok(fs.existsSync(worktree.worktreePath));

    // The branch moves after the check: the worktree goes, the branch and its new commit stay.
    let moved = '';
    const moving: WorktreeGitRunner = async (cwd, args) => {
      const output = await defaultWorktreeGit(cwd, args);
      if (args[0] === 'worktree' && args[1] === 'remove') {
        moved = git(repo, 'commit-tree', `${worktree.branch}^{tree}`, '-p', worktree.branch, '-m', 'later');
        git(repo, 'update-ref', `refs/heads/${worktree.branch}`, moved);
      }
      return output;
    };
    const result = await cleanup({ git: moving }).sweep();
    assert.deepEqual(result.removed.map((removed) => removed.branchDeleted), [false]);
    assert.equal(git(repo, 'rev-parse', worktree.branch), moved);
    // Made again on the branch as it is now.
    getDb().prepare('UPDATE nodes SET deleted_at = NULL WHERE id = ?').run('n-refused');
    assert.equal(await ensureWorkConversationCwd('n-refused'), worktree.sessionCwd);
    assert.equal(git(worktree.worktreePath, 'rev-parse', 'HEAD'), moved);
  });

  test('a session asking for the folder while a removal runs waits for it and gets the worktree made again; one that cannot be made falls back to the workspace folder', async () => {
    const worktree = await workConversation('n-race');
    softDelete('n-race');
    let release!: () => void;
    const removing = new Promise<void>((resolve) => { release = resolve; });
    let reached!: () => void;
    const atRemove = new Promise<void>((resolve) => { reached = resolve; });
    const slow: WorktreeGitRunner = async (cwd, args) => {
      if (args[0] === 'worktree' && args[1] === 'remove') { reached(); await removing; }
      return defaultWorktreeGit(cwd, args);
    };
    const sweep = cleanup({ git: slow }).sweep();
    await atRemove;
    const asked = ensureWorkConversationCwd('n-race');
    release();
    assert.deepEqual((await sweep).removed.map((removed) => removed.nodeId), ['n-race']);
    assert.equal(await asked, worktree.sessionCwd);
    assert.ok(fs.existsSync(path.join(worktree.worktreePath, 'README.md')));
    assert.equal(rowOf('n-race')!.removed_at, null);
    getDb().prepare('UPDATE nodes SET deleted_at = NULL WHERE id = ?').run('n-race');

    // Something else now sits where the worktree goes: never written over.
    const other = await workConversation('n-blocked');
    softDelete('n-blocked');
    assert.equal((await cleanup({ now: () => Date.now() + 11 * 60_000 }).sweep()).removed.length, 1);
    fs.mkdirSync(other.worktreePath);
    fs.writeFileSync(path.join(other.worktreePath, 'mine.txt'), 'the user\'s\n');
    assert.equal(await ensureWorkConversationCwd('n-blocked'), null);
    assert.equal(fs.readFileSync(path.join(other.worktreePath, 'mine.txt'), 'utf8'), 'the user\'s\n');
    assert.ok(rowOf('n-blocked')!.removed_at);
  });

  test('what changes while a pass runs counts: a conversation restored meanwhile is skipped, and one opened during its own check is kept', async () => {
    const first = await workConversation('n-first');
    const second = await workConversation('n-second');
    softDelete('n-first');
    softDelete('n-second');
    // Back from the trash while the pass is on the first one.
    const restoring: WorktreeGitRunner = async (cwd, args) => {
      if (args[0] === 'worktree' && args[1] === 'remove' && args[2] === first.worktreePath) {
        getDb().prepare('UPDATE nodes SET deleted_at = NULL WHERE id = ?').run('n-second');
      }
      return defaultWorktreeGit(cwd, args);
    };
    const result = await cleanup({ git: restoring }).sweep();
    assert.deepEqual(result.removed.map((removed) => removed.nodeId), ['n-first']);
    assert.deepEqual(result.kept, []);
    assert.ok(fs.existsSync(second.worktreePath));
    assert.ok(branchExists(second.branch));

    // A session asks for the folder while git checks it: kept, not removed and made again.
    const third = await workConversation('n-third');
    softDelete('n-third');
    let asked: Promise<string | null> | null = null;
    const opening: WorktreeGitRunner = async (cwd, args) => {
      if (args[0] === 'status' && !asked) asked = ensureWorkConversationCwd('n-third');
      return defaultWorktreeGit(cwd, args);
    };
    const during = await cleanup({ git: opening }).sweep();
    assert.deepEqual(during.removed, []);
    assert.deepEqual(during.kept.map((entry) => [entry.nodeId, entry.reason]), [['n-third', 'in_use']]);
    assert.equal(await asked, third.sessionCwd);
    assert.equal(rowOf('n-third')!.removed_at, null);
  });
});
