import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  DELEGATION_ACCESS, defaultDelegationAccess, delegationAccessAvailable, delegationAccessIsLegacyWrite, delegationGrantWithin,
  effectiveDelegationPolicy, executionEnvironmentTier, readRunDelegation, validateDelegationPolicyBody,
  type DelegationAccess, type DelegationPolicyV1,
} from '../src/index';

const BODY = {
  profiles: { 'codex-quick': { runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol', reasoning: 'xhigh', serviceTier: 'ultrafast' } },
  rules: [
    { taskClass: 'simple_research', profile: 'codex-quick', access: 'read', when: ' one question, no design choices ' },
    { taskClass: 'simple_exec', profile: 'codex-quick', access: 'worktree' },
  ],
};

describe('delegation policy bodies', () => {
  test('a valid body is normalized: nativeSubagents defaults to prompt, text is trimmed, empty options drop', () => {
    const result = validateDelegationPolicyBody({ ...BODY, limits: {}, guidance: '  ' });
    assert.deepEqual(result, {
      ok: true,
      policy: {
        nativeSubagents: 'prompt',
        profiles: BODY.profiles,
        rules: [{ ...BODY.rules[0], when: 'one question, no design choices' }, BODY.rules[1]],
      },
    });
  });

  test('enabled is kept only when false, and must be a boolean', () => {
    const off = validateDelegationPolicyBody({ ...BODY, enabled: false });
    assert.ok(off.ok);
    assert.equal(off.policy.enabled, false);
    assert.deepEqual(validateDelegationPolicyBody(off.policy), off);
    const on = validateDelegationPolicyBody({ ...BODY, enabled: true });
    assert.ok(on.ok);
    assert.equal('enabled' in on.policy, false);
    const rejected = validateDelegationPolicyBody({ ...BODY, enabled: 'no' });
    assert.ok(!rejected.ok);
    assert.equal(rejected.problems[0].path, 'enabled');
  });

  test('a policy that is off applies as none, and still stands in for the scopes above it', () => {
    const at = (scope: DelegationPolicyV1['scope'], enabled?: boolean): DelegationPolicyV1 => ({
      version: 1, scope, scopeId: scope, revision: 1, updatedAt: 0, nativeSubagents: 'prompt', profiles: {}, rules: [],
      ...(enabled === false ? { enabled } : {}),
    });
    assert.equal(effectiveDelegationPolicy({ chat: at('chat', false), workspace: at('workspace'), user: at('user') }), null);
    assert.equal(effectiveDelegationPolicy({ workspace: at('workspace', false), user: at('user') }), null);
    assert.equal(effectiveDelegationPolicy({ chat: null, workspace: null, user: at('user', false) }), null);
    assert.equal(effectiveDelegationPolicy({ chat: at('chat'), user: at('user', false) })?.scope, 'chat');
  });

  test('worktreeBase round-trips on worktree rules and is refused on read-only rules', () => {
    const rule = { ...BODY.rules[1], worktreeBase: 'head' };
    const result = validateDelegationPolicyBody({ ...BODY, rules: [rule] });
    assert.ok(result.ok);
    assert.deepEqual(result.policy.rules, [rule]);
    assert.deepEqual(validateDelegationPolicyBody(result.policy), result);
    for (const invalid of [{ ...rule, access: 'read_only' }, { ...rule, worktreeBase: 'branch' }]) {
      const rejected = validateDelegationPolicyBody({ ...BODY, rules: [invalid] });
      assert.ok(!rejected.ok);
      assert.equal(rejected.problems[0].path, 'rules[0].worktreeBase');
      assert.ok(rejected.problems[0].fix);
    }
  });

  test('every problem is reported with its path and a fix', () => {
    const result = validateDelegationPolicyBody({
      nativeSubagents: 'deny',
      profiles: { 'codex-quick': { runtimeId: 'codex', reasoning: 'huge', serviceTier: 'Ultra Fast' }, 'Bad Name': { runtimeId: 'claude' } },
      rules: [
        { taskClass: 'simple_research', profile: 'codex-quick', access: 'read_only' },
        { taskClass: 'simple_research', profile: 'missing', access: 'admin' },
      ],
      limits: { maxConcurrentPerChat: 0 },
    });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.deepEqual(result.problems.map((problem) => problem.path), [
      'nativeSubagents', 'profiles.codex-quick.reasoning', 'profiles.codex-quick.serviceTier', 'profiles.Bad Name',
      'rules[1].taskClass', 'rules[1].profile', 'rules[1].access', 'limits.maxConcurrentPerChat',
    ]);
    assert.ok(result.problems.every((problem) => problem.message && problem.fix));
    assert.match(result.problems.find((problem) => problem.path === 'rules[1].profile')!.fix, /codex-quick/);
  });

  test('access values from before the four tiers read as their tier, and are written back as those', () => {
    const legacy = validateDelegationPolicyBody({ ...BODY, rules: [
      { taskClass: 'review', profile: 'codex-quick', access: 'read_only' },
      { taskClass: 'exec', profile: 'codex-quick', access: 'git_worktree', worktreeBase: 'head' },
      { taskClass: 'build', profile: 'codex-quick', access: 'write' },
      { taskClass: 'notes', profile: 'codex-quick', access: 'scoped_write', writable: ['docs/'] },
    ] });
    assert.ok(legacy.ok);
    assert.deepEqual(legacy.policy.rules, [
      { taskClass: 'review', profile: 'codex-quick', access: 'read' },
      { taskClass: 'exec', profile: 'codex-quick', access: 'folder', worktreeBase: 'head' },
      { taskClass: 'build', profile: 'codex-quick', access: 'folder' },
      { taskClass: 'notes', profile: 'codex-quick', access: 'folder', writable: ['docs'] },
    ]);
    assert.deepEqual(validateDelegationPolicyBody(legacy.policy), legacy);
    assert.equal(validateDelegationPolicyBody({ ...BODY, rules: [{ taskClass: 'notes', profile: 'codex-quick', access: 'scoped_write' }] }).ok, false);
  });

  test('worktree and folder rules may list folders, normalized; read and full take none', () => {
    for (const access of ['worktree', 'folder']) {
      const scoped = { taskClass: 'notes', profile: 'codex-quick', access, writable: ['./docs/', 'docs/specs', 'mocks'], worktreeBase: 'head' };
      const result = validateDelegationPolicyBody({ ...BODY, rules: [scoped] });
      assert.ok(result.ok, access);
      assert.deepEqual(result.policy.rules, [{ ...scoped, writable: ['docs', 'mocks'] }]);
      assert.deepEqual(validateDelegationPolicyBody(result.policy), result);
    }
    const folder = { taskClass: 'notes', profile: 'codex-quick', access: 'folder' };
    assert.deepEqual(validateDelegationPolicyBody({ ...BODY, rules: [folder] }), { ok: true, policy: { nativeSubagents: 'prompt', profiles: BODY.profiles, rules: [folder] } });
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ ...folder, writable: [] }, 'rules[0].writable'],
      [{ ...folder, writable: ['../elsewhere'] }, 'rules[0].writable'],
      [{ ...folder, writable: ['.'] }, 'rules[0].writable'],
      [{ ...folder, access: 'full', writable: ['docs'] }, 'rules[0].writable'],
      [{ ...BODY.rules[0], writable: ['docs'] }, 'rules[0].writable'],
    ];
    for (const [rule, path] of cases) {
      const rejected = validateDelegationPolicyBody({ ...BODY, rules: [rule] });
      assert.ok(!rejected.ok, JSON.stringify(rule));
      assert.deepEqual(rejected.problems.map((problem) => problem.path), [path]);
      assert.ok(rejected.problems[0].fix);
    }
  });

  test('a body needs profiles and rules', () => {
    const result = validateDelegationPolicyBody({ profiles: {}, rules: [] });
    assert.deepEqual(result.ok ? [] : result.problems.map((problem) => problem.path), ['profiles', 'rules']);
  });
});

describe('delegation grants', () => {
  const at = (access: DelegationAccess, ...writable: string[]) => ({ access, ...(writable.length ? { writable } : {}) });

  test('a spawn may ask for its rule\'s access or less, never more: read < worktree < folder < full', () => {
    for (const [i, ceiling] of DELEGATION_ACCESS.entries()) {
      for (const [j, asked] of DELEGATION_ACCESS.entries()) {
        assert.equal(delegationGrantWithin(at(asked), at(ceiling)), j <= i, `${asked} under ${ceiling}`);
      }
    }
    assert.equal(delegationGrantWithin(at('worktree', 'docs'), at('full')), true);
  });

  test('under a rule narrowed to folders, an ask that writes is narrowed too, each folder one of the rule\'s or inside one', () => {
    assert.equal(delegationGrantWithin(at('read'), at('folder', 'docs')), true);
    assert.equal(delegationGrantWithin(at('worktree', 'docs'), at('folder', 'docs', 'mocks')), true);
    assert.equal(delegationGrantWithin(at('folder', 'docs/specs', 'mocks/a'), at('folder', 'docs', 'mocks')), true);
    assert.equal(delegationGrantWithin(at('folder', 'docs', 'e2e'), at('folder', 'docs', 'mocks')), false);
    assert.equal(delegationGrantWithin(at('folder', 'docsx'), at('folder', 'docs')), false);
    assert.equal(delegationGrantWithin(at('worktree'), at('folder', 'docs')), false);
    assert.equal(delegationGrantWithin(at('full'), at('folder', 'docs')), false);
  });

  test('a spawn that names no access gets the lowest tier that writes here', () => {
    assert.equal(defaultDelegationAccess('read', true), 'read');
    assert.equal(defaultDelegationAccess('read', false), 'read');
    for (const ceiling of ['worktree', 'folder', 'full'] as const) assert.equal(defaultDelegationAccess(ceiling, true), 'worktree');
    assert.equal(defaultDelegationAccess('worktree', false), 'read');
    assert.equal(defaultDelegationAccess('folder', false), 'folder');
    assert.equal(defaultDelegationAccess('full', false), 'folder');
    assert.equal(delegationAccessAvailable('worktree', false), false);
    assert.equal(delegationAccessAvailable('folder', false), true);
  });

  test('a legacy access an agent asks for that wrote is told apart from the new tiers', () => {
    for (const value of ['write', 'scoped_write', 'git_worktree']) assert.equal(delegationAccessIsLegacyWrite(value), true, value);
    for (const value of ['read_only', 'read', 'worktree', 'folder', 'full', 'admin', undefined]) assert.equal(delegationAccessIsLegacyWrite(value), false, String(value));
  });

  test('a Run\'s recorded delegation reads a legacy access as its tier', () => {
    const recorded = { version: 1, scope: 'user', scopeId: 'u', revision: 2, taskClass: 'exec', profileName: 'astra', profile: { runtimeId: 'codex' } };
    assert.equal(readRunDelegation({ ...recorded, access: 'git_worktree' })?.access, 'folder');
    assert.equal(readRunDelegation({ ...recorded, access: 'write' })?.access, 'folder');
    assert.equal(readRunDelegation({ ...recorded, access: 'read_only' })?.access, 'read');
    assert.deepEqual(readRunDelegation({ ...recorded, access: 'scoped_write', writable: ['docs/'] }), { ...recorded, access: 'folder', writable: ['docs'] });
    assert.deepEqual(readRunDelegation({ ...recorded, access: 'worktree', writable: ['docs/'] })?.writable, ['docs']);
    assert.equal(readRunDelegation({ ...recorded, access: 'scoped_write' }), null);
    assert.equal(readRunDelegation({ ...recorded, access: 'admin' }), null);
  });

  test('the tier a Run ran on comes from where it worked', () => {
    const base = { version: 1 as const, cwd: '/w', sourceWorkspaceId: 'w', snapshotHash: 'h', createdAt: 0 };
    assert.equal(executionEnvironmentTier({ ...base, kind: 'git_worktree', baseCommit: 'c' }), 'worktree');
    assert.equal(executionEnvironmentTier({ ...base, kind: 'shared_workspace' }), 'read');
    assert.equal(executionEnvironmentTier({ ...base, kind: 'shared_workspace', access: 'read_only' }), 'read');
    assert.equal(executionEnvironmentTier({ ...base, kind: 'shared_workspace', access: 'read_write', writable: ['docs'] }), 'folder');
    assert.equal(executionEnvironmentTier({ ...base, kind: 'shared_workspace', access: 'read_write', reach: 'machine' }), 'full');
  });
});
