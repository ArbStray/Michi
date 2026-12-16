import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DelegationAccess, DelegationPolicyV1 } from 'michi-shared';
import { spawnAgentRequest, type SpawnAgentRequestContext } from '../src/agents/spawnAgentRequest';

function spawn(ceiling: DelegationAccess, git: boolean, args: Record<string, unknown> = {}, writable?: string[]) {
  const policy: DelegationPolicyV1 = {
    version: 1, scope: 'workspace', scopeId: 'ws', revision: 1, updatedAt: 0, nativeSubagents: 'prompt',
    profiles: { worker: { runtimeId: 'codex' } },
    rules: [{ taskClass: 'build', profile: 'worker', access: ceiling, ...(writable ? { writable } : {}), worktreeBase: 'head' }],
  };
  const context: SpawnAgentRequestContext = {
    workspaceId: 'ws', workspaceIsGit: git, chat: true, policy,
    anchor: { parentRunId: null, parentAttemptId: null, parentNodeId: 'chat', parentTurnId: 'turn', parentMessageId: 'message', parentToolCallId: null },
    defaultCapabilities: () => ({ version: 1, entries: [] }),
  };
  return spawnAgentRequest({ taskClass: 'build', task: 'Change the requested files', completionMode: 'wait', ...args }, context);
}

test('folder ceiling defaults to a worktree with Git and to in-place writes without Git', () => {
  const git = spawn('folder', true);
  assert.deepEqual(git.request.environment, { version: 1, kind: 'git_worktree', base: 'head' });
  assert.equal(git.delegation?.access, 'worktree');
  assert.match(git.request.ephemeralDefinition!.instructions, /Change files only here, never in the workspace itself/);
  const plain = spawn('folder', false);
  assert.deepEqual(plain.request.environment, { version: 1, kind: 'shared_workspace', access: 'read_write' });
  assert.equal(plain.delegation?.access, 'folder');
});

test('worktree ceiling without Git reads only and explains why in the spawn result', () => {
  const result = spawn('worktree', false);
  assert.deepEqual(result.request.environment, { version: 1, kind: 'shared_workspace', access: 'read_only' });
  assert.equal(result.delegation?.access, 'read');
  assert.equal(result.request.ephemeralDefinition!.instructions, 'Read only: do not change files.');
  assert.match((result as { note?: string }).note ?? '', /reads only.*worktree.*not a Git repository/i);
  assert.equal((spawn('worktree', false, { access: 'read' }) as { note?: string }).note, undefined);
});

test('explicit folder writes in place in Git and cannot use baseRef', () => {
  const result = spawn('folder', true, { access: 'folder' });
  assert.deepEqual(result.request.environment, { version: 1, kind: 'shared_workspace', access: 'read_write' });
  assert.equal(result.delegation?.access, 'folder');
  assert.match(result.request.ephemeralDefinition!.instructions, /workspace folder itself.*changes land at once.*only what the task asks/);
  assert.throws(() => spawn('folder', true, { access: 'folder', baseRef: 'main' }), /baseRef requires.*worktree.*Fix:/);
});

test('explicit full gives machine reach while its default still uses a worktree', () => {
  for (const git of [true, false]) {
    const full = spawn('full', git, { access: 'full' });
    assert.deepEqual(full.request.environment, { version: 1, kind: 'shared_workspace', access: 'read_write', reach: 'machine' });
    assert.equal(full.delegation?.access, 'full');
    assert.match(full.request.ephemeralDefinition!.instructions, /home and temp folders/);
    assert.match(full.request.ephemeralDefinition!.instructions, /Credential stores and Michi's data stay closed/);
    assert.match(full.request.ephemeralDefinition!.instructions, /sending, pushing, publishing and deleting still ask/i);
  }
  assert.equal(spawn('full', true).delegation?.access, 'worktree');
});

test('legacy write asks use default placement and scoped_write keeps its folders', () => {
  for (const access of ['write', 'scoped_write', 'git_worktree']) {
    for (const git of [true, false]) {
      const result = spawn('folder', git, { access, ...(access === 'scoped_write' ? { writable: ['docs/'] } : {}) });
      assert.equal(result.request.environment.kind, git ? 'git_worktree' : 'shared_workspace', `${access}, git=${git}`);
      assert.equal(result.delegation?.access, git ? 'worktree' : 'folder');
      if (access === 'scoped_write') assert.deepEqual(result.delegation?.writable, ['docs']);
    }
  }
  assert.equal(spawn('read', true, { access: 'write' }).delegation?.access, 'read');
  assert.equal(spawn('folder', true, { access: 'read_only' }).delegation?.access, 'read');
});

test('narrowed ceilings inherit folders and refuse escapes at either writing tier', () => {
  for (const ceiling of ['worktree', 'folder'] as const) {
    const inherited = spawn(ceiling, true, {}, ['docs']);
    assert.deepEqual(inherited.delegation?.writable, ['docs']);
    assert.deepEqual(inherited.request.environment, { version: 1, kind: 'git_worktree', base: 'head', writable: ['docs'] });
    for (const access of ceiling === 'folder' ? ['worktree', 'folder'] : ['worktree']) {
      assert.deepEqual(spawn(ceiling, true, { access, writable: ['docs/guide'] }, ['docs']).delegation?.writable, ['docs/guide']);
      assert.throws(() => spawn(ceiling, true, { access, writable: ['docs-other'] }, ['docs']), /allows at most.*docs.*Fix:/);
    }
  }
  assert.deepEqual(spawn('folder', false, {}, ['docs']).request.environment,
    { version: 1, kind: 'shared_workspace', access: 'read_write', writable: ['docs'] });
  assert.deepEqual(spawn('folder', true, { access: 'folder' }, ['docs']).request.environment,
    { version: 1, kind: 'shared_workspace', access: 'read_write', writable: ['docs'] });
  assert.equal(spawn('worktree', false, {}, ['docs']).delegation?.writable, undefined);
});

test('invalid tiers, folders on read or full, and explicit worktree without Git give fixes', () => {
  assert.throws(() => spawn('folder', false, { access: 'worktree' }), /Fix: [Pp]ass folder, or leave access out/);
  assert.throws(() => spawn('worktree', true, { access: 'folder' }), /allows at most worktree.*Fix:/);
  assert.throws(() => spawn('folder', true, { access: 'full' }), /allows at most folder.*Fix:/);
  for (const access of ['read', 'full']) {
    assert.throws(() => spawn('full', true, { access, writable: ['docs'] }), /writable.*worktree or folder.*Fix:/);
  }
  assert.throws(() => spawn('folder', true, { access: 'admin' }), /unknown delegation access.*Fix:/);
});

test('a profile spawn reads unless it asks, and may ask for what a rule gives that profile', () => {
  const byProfile = (git: boolean, args: Record<string, unknown>) => {
    const policy: DelegationPolicyV1 = {
      version: 1, scope: 'workspace', scopeId: 'ws', revision: 1, updatedAt: 0, nativeSubagents: 'prompt',
      profiles: { worker: { runtimeId: 'codex' }, reader: { runtimeId: 'codex' } },
      rules: [
        { taskClass: 'review', profile: 'worker', access: 'read' },
        { taskClass: 'build', profile: 'worker', access: 'folder', worktreeBase: 'head' },
        { taskClass: 'notes', profile: 'reader', access: 'read' },
      ],
    };
    const context: SpawnAgentRequestContext = {
      workspaceId: 'ws', workspaceIsGit: git, chat: true, policy,
      anchor: { parentRunId: null, parentAttemptId: null, parentNodeId: 'chat', parentTurnId: 'turn', parentMessageId: 'message', parentToolCallId: null },
      defaultCapabilities: () => ({ version: 1, entries: [] }),
    };
    return spawnAgentRequest({ task: 'Work', completionMode: 'wait', ...args }, context);
  };
  assert.deepEqual(byProfile(true, { profile: 'worker' }).request.environment, { version: 1, kind: 'shared_workspace', access: 'read_only' });
  const legacy = byProfile(true, { profile: 'worker', access: 'write' });
  assert.deepEqual(legacy.request.environment, { version: 1, kind: 'git_worktree', base: 'head' });
  assert.equal(legacy.delegation?.access, 'worktree');
  assert.deepEqual(byProfile(false, { profile: 'worker', access: 'write' }).request.environment, { version: 1, kind: 'shared_workspace', access: 'read_write' });
  assert.deepEqual(byProfile(true, { profile: 'worker', access: 'folder' }).request.environment, { version: 1, kind: 'shared_workspace', access: 'read_write' });
  assert.throws(() => byProfile(true, { profile: 'worker', access: 'full' }), /at most folder/);
  assert.throws(() => byProfile(true, { profile: 'reader', access: 'worktree' }), /at most read/);
});
