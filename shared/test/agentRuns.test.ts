import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentRunCompletionMode, AgentRunInvocationMode, AgentRunStatus, agentRunCollaboratorId, agentRunConclusion, isAgentRunTerminal, parsePlannedCallsV1, parseAgentRunBackupFragmentV2, isValidAgentRunTransition, parseAgentRunDtoV1, parseSpawnAgentRunRequestV1, isDelegatedSubagentRun, type ParentInvocationAnchorV1 } from '../src/index';

test('an Agent Run is terminal exactly when the state machine leaves it nowhere to go', () => {
  const statuses = Object.values(AgentRunStatus);
  for (const status of statuses) {
    const stuck = statuses.every((next) => !isValidAgentRunTransition(status, next));
    assert.equal(isAgentRunTerminal(status), stuck, status);
  }
});

const run = {
  version: 1, id: 'ar_1', ownerUserId: 'owner', workspaceId: 'ws', definitionId: null, definitionRevision: null,
  effectiveDefinition: {
    version: 1, name: 'step', description: 'step', instructions: '', runtimeProfile: { version: 1, runtimeId: 'codex' }, fallbackChain: [],
    capabilitySnapshot: { version: 1, entries: [] },
    permissionPolicy: { version: 1, preset: 'research', categories: {}, maxDelegationDepth: 1, maxConcurrentRuns: 1, maxWallTimeMs: 1000, maxAttempts: 1 },
    contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true, allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 100 },
  },
  invocationMode: AgentRunInvocationMode.Manual, completionMode: AgentRunCompletionMode.Detach,
  parentRunId: null, parentAttemptId: null, parentNodeId: null, parentTurnId: null, parentMessageId: null, parentToolCallId: null,
  task: 'Review the draft', contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 }, expectedResult: null,
  executionEnvironment: { version: 1, kind: 'shared_workspace', cwd: '/tmp', sourceWorkspaceId: 'ws', snapshotHash: 'c'.repeat(64), createdAt: 1 },
  status: AgentRunStatus.Running, waitingReason: null, activeAttemptId: null, resultBundle: null, latestEventSeq: 0,
  createdAt: 100, startedAt: 100, completedAt: null, archivedAt: null, expiresAt: null,
};

test('an Agent Run that is a script workflow\'s step keeps its workflow run; others have none', () => {
  assert.equal(parseAgentRunDtoV1({ ...run, workflowRunId: 'wfr_script' }).workflowRunId, 'wfr_script');
  assert.equal('workflowRunId' in parseAgentRunDtoV1(run), false);
  assert.equal('workflowRunId' in parseAgentRunDtoV1({ ...run, workflowRunId: null }), false);
});

test('direct subagents inherit permission policy in every delegated completion mode', () => {
  const delegated = { ...run, invocationMode: AgentRunInvocationMode.Delegated };
  const chat = { ...delegated, parentNodeId: 'chat', parentTurnId: 'turn', parentMessageId: 'message' };
  const nested = { ...delegated, parentRunId: 'parent', parentAttemptId: 'attempt' };
  for (const completionMode of Object.values(AgentRunCompletionMode)) {
    for (const child of [chat, nested]) {
      assert.equal(isDelegatedSubagentRun(parseAgentRunDtoV1({ ...child, completionMode })), true);
      assert.equal(isDelegatedSubagentRun({ ...child, workflowRunId: 'script' }), false);
    }
  }
  assert.equal(isDelegatedSubagentRun(parseAgentRunDtoV1(run)), false);
  assert.equal(isDelegatedSubagentRun(delegated), false);
});

test('worktree base survives request and snapshot parsing', () => {
  const request = { ...run, agentId: 'agent', ephemeralDefinition: null, permissionRestriction: null, runTtlMs: null };
  const environment = { version: 1, kind: 'git_worktree' };
  const snapshot = { ...run.executionEnvironment, ...environment, baseCommit: 'commit' };
  for (const base of ['head', 'checkout']) {
    assert.deepEqual(parseSpawnAgentRunRequestV1({ ...request, environment: { ...environment, base } }).environment, { ...environment, base });
    assert.equal(parseAgentRunDtoV1({ ...run, executionEnvironment: { ...snapshot, base } }).executionEnvironment.base, base);
  }
  assert.equal(parseAgentRunDtoV1({ ...run, executionEnvironment: snapshot }).executionEnvironment.base, undefined);
  assert.throws(() => parseSpawnAgentRunRequestV1({ ...request, environment: { ...environment, base: 'branch' } }), /environment.base/);
  assert.throws(() => parseAgentRunDtoV1({ ...run, executionEnvironment: { ...snapshot, base: 'branch' } }), /executionEnvironment.base/);
});

test('only clean worktree requests accept branch, tag or commit names', () => {
  const request = { ...run, agentId: 'agent', ephemeralDefinition: null, permissionRestriction: null, runTtlMs: null };
  const worktree = { version: 1, kind: 'git_worktree' };
  const parse = (environment: unknown) => parseSpawnAgentRunRequestV1({ ...request, environment }).environment;
  for (const baseRef of ['feat/review', 'v1.2-rc_1', 'abc123', 'x'.repeat(200)]) {
    for (const environment of [{ ...worktree, baseRef }, { ...worktree, base: 'head', baseRef }]) {
      assert.deepEqual(parse(environment), environment);
    }
  }
  for (const baseRef of [null, '', '-x', 'a..b', 'refs//a', 'a/', 'a.', 'a.lock', 'HEAD~1', 'x\n', 'x'.repeat(201)]) {
    assert.throws(() => parse({ ...worktree, baseRef }), /environment.baseRef/);
  }
  const baseRef = 'feat/review';
  assert.throws(() => parse({ ...worktree, base: 'checkout', baseRef }), /baseRef.*checkout/);
  for (const kind of ['auto', 'shared_workspace']) {
    assert.throws(() => parse({ version: 1, kind, access: 'read_only', baseRef }), /baseRef.*git_worktree/);
  }
  const snapshot = { ...run.executionEnvironment, ...worktree, base: 'head', baseRef, baseCommit: 'abc123' };
  assert.deepEqual(parseAgentRunDtoV1({ ...run, executionEnvironment: snapshot }).executionEnvironment, snapshot);
  assert.throws(() => parseAgentRunDtoV1({ ...run, executionEnvironment: { ...run.executionEnvironment, baseRef } }), /baseRef.*git_worktree/);
  assert.throws(() => parseAgentRunDtoV1({ ...run, executionEnvironment: { ...snapshot, baseRef: 123 } }), /baseRef.*string/);
});

test('a backup fragment bounds each record by the public payload budget, not the whole owner history', () => {
  const event = (i: number) => ({ id: `event-${i}`, payload: { version: 1, a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 } });
  const fragment = { version: 2, scope: 'owner_full', workspaceId: null, definitions: [], runs: [], attempts: [],
    events: Array.from({ length: 1_000 }, (_, i) => event(i)), interactions: [], watches: [], deliveries: [] };
  assert.equal(parseAgentRunBackupFragmentV2(fragment).events.length, 1_000);
  assert.throws(() => parseAgentRunBackupFragmentV2({ ...fragment, events: [{ ...event(0), payload: { apiKey: 'x' } }] }),
    /backup\.events\[0\]\.payload\.apiKey: secret-bearing fields are forbidden/);
  assert.throws(() => parseAgentRunBackupFragmentV2({ ...fragment, events: [{ ...event(0), payload: { list: Array(300).fill(0) } }] }),
    /backup\.events\[0\]\.payload\.list: must contain at most 256 items/);
});

test('writable folders ride on read-write environments only, normalized', () => {
  const request = { ...run, agentId: 'agent', ephemeralDefinition: null, permissionRestriction: null, runTtlMs: null };
  const parse = (environment: unknown) => parseSpawnAgentRunRequestV1({ ...request, environment }).environment;
  assert.deepEqual(parse({ version: 1, kind: 'git_worktree', writable: ['./docs/'] }), { version: 1, kind: 'git_worktree', writable: ['docs'] });
  assert.deepEqual(parse({ version: 1, kind: 'shared_workspace', access: 'read_write', writable: ['docs', 'docs/a'] }),
    { version: 1, kind: 'shared_workspace', access: 'read_write', writable: ['docs'] });
  for (const environment of [
    { version: 1, kind: 'auto', writable: ['docs'] },
    { version: 1, kind: 'shared_workspace', access: 'read_only', writable: ['docs'] },
    { version: 1, kind: 'git_worktree', writable: ['../x'] },
    { version: 1, kind: 'git_worktree', writable: [] },
  ]) assert.throws(() => parse(environment), /environment.writable/);
  const snapshot = { ...run.executionEnvironment, kind: 'git_worktree', baseCommit: 'abc123', writable: ['docs'] };
  assert.deepEqual(parseAgentRunDtoV1({ ...run, executionEnvironment: snapshot }).executionEnvironment.writable, ['docs']);
  assert.throws(() => parseAgentRunDtoV1({ ...run, executionEnvironment: { ...run.executionEnvironment, kind: 'shared_workspace', access: 'read_only', writable: ['docs'] } }),
    /executionEnvironment.writable/);
});

test('the machine reach (full access) rides on a read-write shared workspace without folders only', () => {
  const request = { ...run, agentId: 'agent', ephemeralDefinition: null, permissionRestriction: null, runTtlMs: null };
  const parse = (environment: unknown) => parseSpawnAgentRunRequestV1({ ...request, environment }).environment;
  const full = { version: 1, kind: 'shared_workspace', access: 'read_write', reach: 'machine' };
  assert.deepEqual(parse(full), full);
  for (const environment of [
    { ...full, access: 'read_only' },
    { ...full, writable: ['docs'] },
    { ...full, reach: 'everything' },
    { version: 1, kind: 'git_worktree', reach: 'machine' },
    { version: 1, kind: 'auto', reach: 'machine' },
  ]) assert.throws(() => parse(environment), /environment.reach/, JSON.stringify(environment));
  const snapshot = { ...run.executionEnvironment, kind: 'shared_workspace', access: 'read_write', reach: 'machine' };
  assert.equal(parseAgentRunDtoV1({ ...run, executionEnvironment: snapshot }).executionEnvironment.reach, 'machine');
  for (const environment of [{ ...snapshot, access: 'read_only' }, { ...snapshot, writable: ['docs'] }, { ...snapshot, kind: 'git_worktree', baseCommit: 'abc123' }]) {
    assert.throws(() => parseAgentRunDtoV1({ ...run, executionEnvironment: environment }), /executionEnvironment.reach/, JSON.stringify(environment));
  }
});

test('a stored Run whose Parent was deleted reads with no Parent; a spawn request still needs one', () => {
  const none = { parentRunId: null, parentAttemptId: null, parentNodeId: null, parentTurnId: null, parentMessageId: null, parentToolCallId: null };
  const anchorsOf = (dto: ParentInvocationAnchorV1) => Object.fromEntries(Object.keys(none).map((key) => [key, dto[key as keyof ParentInvocationAnchorV1]]));
  const delegated = { ...run, invocationMode: AgentRunInvocationMode.Delegated, status: AgentRunStatus.Completed, completedAt: 200 };
  // SQLite nulls each Parent column on its own as the chat, its turn or message, or the Parent Run or Attempt goes.
  for (const left of [
    { parentToolCallId: 'tool' },
    { parentTurnId: 'turn', parentToolCallId: 'tool' },
    { parentNodeId: 'chat', parentTurnId: 'turn', parentToolCallId: 'tool' },
    { parentAttemptId: 'attempt', parentToolCallId: 'tool' },
    {},
  ]) assert.deepEqual(anchorsOf(parseAgentRunDtoV1({ ...delegated, ...none, ...left })), none, JSON.stringify(left));
  assert.deepEqual(anchorsOf(parseAgentRunDtoV1({ ...delegated, ...none, parentRunId: 'parent', parentToolCallId: 'tool' })),
    { ...none, parentRunId: 'parent', parentToolCallId: 'tool' });
  assert.equal(isDelegatedSubagentRun(parseAgentRunDtoV1({ ...delegated, ...none, parentToolCallId: 'tool' })), false);
  assert.throws(() => parseAgentRunDtoV1({ ...run, ...none, parentNodeId: 'chat', parentTurnId: 'turn', parentMessageId: 'message' }),
    /manual invocation cannot have Parent anchors/);

  const request = { ...run, invocationMode: AgentRunInvocationMode.Delegated, agentId: 'agent', ephemeralDefinition: null,
    permissionRestriction: null, runTtlMs: null, environment: { version: 1, kind: 'git_worktree' } };
  assert.throws(() => parseSpawnAgentRunRequestV1({ ...request, parentToolCallId: 'tool' }), /requires parentMessageId/);
  assert.throws(() => parseSpawnAgentRunRequestV1(request), /delegated invocation requires a Parent anchor/);
});

test('a Run\'s conclusion reads its result, not only how its lifecycle ended', () => {
  const handoff = { conclusion: 'c', artifactsOrChanges: '', unresolvedIssues: '' };
  const bundle = (status: string, source = 'submitted') => ({ version: 1, status, source, handoff, artifacts: [], resourceMutations: [], externalActions: [] });
  const finished = (resultBundle: unknown) => parseAgentRunDtoV1({ ...run, status: AgentRunStatus.Completed, completedAt: 200, resultBundle });
  for (const status of [AgentRunStatus.Queued, AgentRunStatus.Preparing, AgentRunStatus.Running, AgentRunStatus.Recovering]) assert.equal(agentRunConclusion({ status, resultBundle: null }), 'pending', status);
  assert.equal(agentRunConclusion({ status: AgentRunStatus.Waiting, resultBundle: null }), 'pending');
  assert.equal(agentRunConclusion({ status: AgentRunStatus.Failed, resultBundle: null }), 'failed');
  assert.equal(agentRunConclusion({ status: AgentRunStatus.Cancelled, resultBundle: null }), 'stopped');
  assert.equal(agentRunConclusion(finished(bundle('completed'))), 'done');
  assert.equal(agentRunConclusion(finished(bundle('completed', 'inferred'))), 'unverified');
  assert.equal(agentRunConclusion(finished(null)), 'unverified');
  assert.equal(agentRunConclusion(finished(bundle('partial'))), 'partial');
  assert.equal(agentRunConclusion(finished(bundle('blocked'))), 'blocked');
  assert.equal(agentRunConclusion(finished(bundle('failed'))), 'failed');
  assert.equal(agentRunConclusion(finished(bundle('cancelled'))), 'stopped');
});

test('a successor Run names its predecessor and the chain\'s first Run; a first Run is its own collaborator', () => {
  const successor = parseAgentRunDtoV1({ ...run, id: 'ar_3', predecessorRunId: 'ar_2', collaboratorId: 'ar_1', role: '  Code \n reviewer ' });
  assert.deepEqual([successor.predecessorRunId, successor.collaboratorId, successor.role, agentRunCollaboratorId(successor)], ['ar_2', 'ar_1', 'Code reviewer', 'ar_1']);
  const first = parseAgentRunDtoV1(run);
  assert.equal(agentRunCollaboratorId(first), 'ar_1');
  assert.equal(['predecessorRunId', 'collaboratorId', 'role'].some((key) => key in first), false);
  assert.equal('collaboratorId' in parseAgentRunDtoV1({ ...run, collaboratorId: 'ar_1', predecessorRunId: null, role: ' ' }), false);
  assert.throws(() => parseAgentRunDtoV1({ ...run, collaboratorId: 'ar_0' }), /collaboratorId: must be the Run itself/);
  assert.throws(() => parseAgentRunDtoV1({ ...run, predecessorRunId: 'ar_0' }), /collaboratorId: must name the chain's first Run/);
  assert.throws(() => parseAgentRunDtoV1({ ...run, predecessorRunId: 'ar_0', collaboratorId: 'ar_1' }), /collaboratorId: must name/);
  assert.throws(() => parseAgentRunDtoV1({ ...run, predecessorRunId: 'ar_1', collaboratorId: 'ar_0' }), /predecessorRunId: must not be the Run itself/);
  assert.throws(() => parseAgentRunDtoV1({ ...run, role: 'r'.repeat(41) }), /role: must be at most 40/);

  const request = { ...run, agentId: 'agent', ephemeralDefinition: null, permissionRestriction: null, runTtlMs: null, environment: { version: 1, kind: 'auto' } };
  const spawn = parseSpawnAgentRunRequestV1({ ...request, predecessorRunId: 'ar_2', role: 'Reviewer' });
  assert.deepEqual([spawn.predecessorRunId, spawn.role], ['ar_2', 'Reviewer']);
  const plain = parseSpawnAgentRunRequestV1({ ...request, predecessorRunId: null, role: null, plannedCalls: null });
  assert.equal(['predecessorRunId', 'role', 'plannedCalls'].some((key) => key in plain), false);
});

test('planned calls keep only their structure, bounded', () => {
  const planned = { version: 1, commands: [{ command: 'npm test', cwd: 'frontend' }, { command: 'git commit -m x' }], reads: ['.env.local', 'node_modules/.cache'], network: true, commit: true };
  assert.deepEqual(parsePlannedCallsV1(planned), planned);
  assert.deepEqual(parsePlannedCallsV1({ version: 1, notes: 'will run tests' }), { version: 1 });
  const request = { ...run, agentId: 'agent', ephemeralDefinition: null, permissionRestriction: null, runTtlMs: null, environment: { version: 1, kind: 'auto' } };
  assert.deepEqual(parseSpawnAgentRunRequestV1({ ...request, plannedCalls: planned }).plannedCalls, planned);
  assert.throws(() => parsePlannedCallsV1({ version: 2 }), /plannedCalls.version/);
  assert.throws(() => parsePlannedCallsV1({ version: 1, network: 'yes' }), /plannedCalls.network: must be a boolean/);
  assert.throws(() => parsePlannedCallsV1({ version: 1, commands: [{ command: ' ' }] }), /commands\[0\].command: must not be empty/);
  assert.throws(() => parsePlannedCallsV1({ version: 1, reads: ['a', 'a'] }), /reads: must not contain duplicates/);
  assert.throws(() => parsePlannedCallsV1({ version: 1, reads: Array.from({ length: 65 }, (_, i) => `f${i}`) }), /at most 64 items/);
  assert.throws(() => parseSpawnAgentRunRequestV1({ ...request, plannedCalls: { version: 1, commit: 1 } }), /spawn.plannedCalls.commit/);
});
