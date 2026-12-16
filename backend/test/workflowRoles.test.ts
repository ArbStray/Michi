import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DelegationPolicyV1 } from 'michi-shared';
import { resolveRole, stepIsolation, stepIsolationRefusal } from '../src/services/workflows/roles';

const POLICY: DelegationPolicyV1 = {
  version: 1, scope: 'workspace', scopeId: 'ws-a', revision: 3, updatedAt: 1, nativeSubagents: 'prompt',
  profiles: {
    deep: { runtimeId: 'claude', modelId: 'claude-opus' },
    'codex-quick': { runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol', reasoning: 'xhigh' },
  },
  rules: [
    { taskClass: 'review', profile: 'codex-quick', access: 'read' },
    { taskClass: 'simple_exec', profile: 'codex-quick', access: 'worktree' },
  ],
  limits: { maxWallTimeMs: 120_000, maxTokens: 50_000 },
};

function role(spec: unknown, policy: DelegationPolicyV1 | null = POLICY, workspaceIsGit?: boolean) {
  const resolved = resolveRole(policy, spec, 'meta.agents.r', { workspaceIsGit });
  assert.ok(resolved.ok, JSON.stringify(!resolved.ok && resolved.problems));
  return resolved.role;
}

function problems(spec: unknown, policy: DelegationPolicyV1 | null = POLICY, workspaceIsGit?: boolean) {
  const resolved = resolveRole(policy, spec, 'meta.agents.r', { workspaceIsGit });
  assert.equal(resolved.ok, false);
  return resolved.ok ? [] : resolved.problems;
}

test('a taskClass takes its rule\'s profile and access, under the policy\'s limits, and keeps where it came from', () => {
  const review = role({ taskClass: 'review' });
  assert.deepEqual(review.profile, POLICY.profiles['codex-quick']);
  assert.equal(review.access, 'read-only');
  assert.deepEqual(review.environment, { version: 1, kind: 'shared_workspace', access: 'read_only' });
  assert.equal(review.permissionPolicy.preset, 'research');
  assert.equal(review.permissionPolicy.maxTokens, 50_000);
  assert.deepEqual(review.source, { scope: 'workspace', scopeId: 'ws-a', revision: 3, taskClass: 'review', profileName: 'codex-quick' });

  const exec = role({ taskClass: 'simple_exec' });
  assert.equal(exec.access, 'write');
  assert.equal(exec.isolation, 'worktree');
  assert.deepEqual(exec.environment, { version: 1, kind: 'git_worktree' });
  assert.equal(exec.permissionPolicy.preset, 'build');
  assert.equal(role({ taskClass: 'simple_exec', access: 'read-only' }).access, 'read-only', 'a role may read where its rule lets it write');
});

test('a worktree role takes the base from its matched rule', () => {
  const policy: DelegationPolicyV1 = { ...POLICY, rules: [{ ...POLICY.rules[1], worktreeBase: 'head' }] };
  assert.deepEqual(role({ taskClass: 'simple_exec' }, policy).environment, { version: 1, kind: 'git_worktree', base: 'head' });
});

test('a scoped rule gives a write role only its folders in a worktree', () => {
  const policy: DelegationPolicyV1 = { ...POLICY, rules: [{ taskClass: 'docs', profile: 'deep', access: 'worktree', writable: ['docs'], worktreeBase: 'head' }] };
  const scoped = role({ taskClass: 'docs' }, policy);
  assert.equal(scoped.access, 'write');
  assert.equal(scoped.permissionPolicy.preset, 'build');
  assert.deepEqual(scoped.environment, { version: 1, kind: 'git_worktree', base: 'head', writable: ['docs'] });
  assert.deepEqual(role({ taskClass: 'docs', access: 'read-only' }, policy).environment, { version: 1, kind: 'shared_workspace', access: 'read_only' });
  assert.match(problems({ taskClass: 'docs', isolation: 'none' }, policy)[0].message, /writes only in a worktree/);
});

test('a worktree ceiling without Git reads only, including an explicit write ask', () => {
  for (const access of [undefined, 'write']) {
    const result = role({ taskClass: 'simple_exec', ...(access ? { access } : {}) }, POLICY, false);
    assert.equal(result.access, 'read-only');
    assert.equal(result.isolation, 'none');
    assert.deepEqual(result.environment, { version: 1, kind: 'shared_workspace', access: 'read_only' });
    assert.equal(result.permissionPolicy.preset, 'research');
  }
});

test('folder and full ceilings default to worktrees with Git and allow in-place roles and steps', () => {
  for (const access of ['folder', 'full'] as const) {
    const policy: DelegationPolicyV1 = { ...POLICY, rules: [{ taskClass: 'build', profile: 'deep', access }] };
    const git = role({ taskClass: 'build' }, policy, true);
    assert.deepEqual(git.environment, { version: 1, kind: 'git_worktree' });
    assert.equal(stepIsolationRefusal('r', git, 'none'), null);
    assert.equal(stepIsolation(git, 'none'), 'none');
    for (const workspaceIsGit of [true, false]) {
      const inPlace = role({ taskClass: 'build', isolation: 'none' }, policy, workspaceIsGit);
      assert.deepEqual(inPlace.environment, { version: 1, kind: 'shared_workspace', access: 'read_write' });
    }
    assert.deepEqual(role({ taskClass: 'build' }, policy, false).environment,
      { version: 1, kind: 'shared_workspace', access: 'read_write' });
    assert.match(problems({ taskClass: 'build', isolation: 'worktree' }, policy, false)[0].message, /not a Git repository/);
  }
});

test('folder ceilings retain writable folders in place; worktree ceilings refuse in-place steps', () => {
  const policy: DelegationPolicyV1 = { ...POLICY, rules: [{ taskClass: 'docs', profile: 'deep', access: 'folder', writable: ['docs'] }] };
  assert.deepEqual(role({ taskClass: 'docs', isolation: 'none' }, policy).environment,
    { version: 1, kind: 'shared_workspace', access: 'read_write', writable: ['docs'] });
  assert.notEqual(stepIsolationRefusal('r', role({ taskClass: 'simple_exec' }), 'none'), null);
  assert.equal(role({ runtime: 'claude', access: 'write' }, policy, false).isolation, 'none');
});

test('a taskClass rule caps what the role may do', () => {
  assert.match(problems({ taskClass: 'review', access: 'write' })[0].message, /taskClass "review" reads only/);
  assert.match(problems({ taskClass: 'simple_exec', isolation: 'none' })[0].message, /writes only in a worktree/);
  const thread = problems({ taskClass: 'simple_exec', executor: 'thread' })[0];
  assert.equal(thread.path, 'meta.agents.r.executor');
  assert.match(thread.fix, /executor "run"/);
});

test('a profile or a runtime written out reads by default, and may write in a worktree or in this checkout', () => {
  const author = role({ profile: 'deep', access: 'write', executor: 'thread', context: 'fork' });
  assert.deepEqual([author.profile.runtimeId, author.access, author.executor, author.context, author.isolation], ['claude', 'write', 'thread', 'fork', 'none']);
  assert.equal(author.source?.taskClass, null);

  const written = role({ runtime: 'codex', model: 'openai.gpt-6.1-sol', effort: 'xhigh', tier: 'ultrafast' }, null);
  assert.deepEqual(written.profile, { runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol', reasoning: 'xhigh', serviceTier: 'ultrafast' });
  assert.deepEqual([written.access, written.executor, written.context, written.isolation, written.source], ['read-only', 'run', 'fresh', 'none', null]);
  assert.equal(written.permissionPolicy.maxTokens, null, 'no policy limits for a runtime written out');

  const inPlace = role({ runtime: 'claude', access: 'write', isolation: 'none' });
  assert.deepEqual(inPlace.environment, { version: 1, kind: 'shared_workspace', access: 'read_write' });
  assert.equal(role({ runtime: 'claude', access: 'write' }).isolation, 'worktree', 'a run that writes defaults to a worktree');
});

test('a writing thread may request its own conversation worktree and falls back in a non-Git workspace', () => {
  const spec = { runtime: 'codex', access: 'write', executor: 'thread', isolation: 'worktree' };
  assert.equal(role(spec).isolation, 'worktree');
  assert.equal(role(spec, null, false).isolation, 'none');
});

test('every wrong field is named with its path and a fix', () => {
  const none = problems({ access: 'read-only' });
  assert.deepEqual(none.map((problem) => problem.path), ['meta.agents.r']);
  assert.match(none[0].fix, /exactly one/);
  assert.match(problems({ taskClass: 'review', profile: 'deep' })[0].message, /names taskClass and profile/);
  assert.deepEqual(problems({ taskClass: 'deep_design' })[0], {
    path: 'meta.agents.r.taskClass', message: 'the workspace delegation policy has no rule for taskClass "deep_design"', fix: 'Use one of: review, simple_exec',
  });
  assert.match(problems({ profile: 'deep' }, null)[0].message, /no delegation policy/);
  const many = problems({ runtime: 'Codex!', effort: 'huge', tier: 'Warp 9', modle: 'x', context: 'fork', executor: 'job' });
  assert.deepEqual(many.map((problem) => problem.path).sort(), [
    'meta.agents.r.context', 'meta.agents.r.effort', 'meta.agents.r.executor', 'meta.agents.r.modle', 'meta.agents.r.runtime', 'meta.agents.r.tier',
  ]);
  assert.match(problems({ profile: 'deep', model: 'x' })[0].message, /model is set by the delegation policy's profile/);
  assert.match(problems({ runtime: 'claude', isolation: 'worktree' })[0].message, /read-only role needs no worktree/);
  assert.equal(problems('codex')[0].path, 'meta.agents.r');
});
