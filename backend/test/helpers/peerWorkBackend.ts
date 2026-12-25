// Two-backend P2 fixture: real HTTP, database, Run coordinator and scheduler; only the runtime is stubbed.
import express from 'express';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { AgentPolicyCategory, AgentPolicyDecision, type ResultBundleV1 } from 'michi-shared';
import { initDb, getDb } from '../../src/services/db';
import { getWorkspace } from '../../src/services/dbRepository';
import { AgentRunsRepository } from '../../src/services/agentRunsRepository';
import { AgentRunCoordinator } from '../../src/agents/runs/agentRunCoordinator';
import { DEFAULT_PLATFORM_POLICY } from '../../src/agents/runs/effectivePermissionPolicy';
import type { AgentRunExecutionOutcome, AgentRunExecutor } from '../../src/agents/runs/ports';
import { configurePeerWork } from '../../src/services/crossMachine/peerWork';
import { configurePeerInbound, resumePeerWrites } from '../../src/services/crossMachine/peerInbound';
import { getAgentConfig } from '../../src/services/agentConfig';
import { setupPeerRoutes } from '../../src/routes/peer';
import { ScheduledJobScheduler } from '../../src/services/scheduledJobs/scheduler';
import { ScheduledJobsRepository } from '../../src/services/scheduledJobs/repository';
import { ScheduledJobEventBus } from '../../src/services/scheduledJobs/events';
import { configureScheduledJobTools } from '../../src/agents/scheduledJobTools';
import { writeDelegationPolicy } from '../../src/services/delegationPolicies';
import { LOCAL_AGENT_OWNER_ID } from '../../src/services/agentOwner';
import { updateCrossMachineSettings } from '../../src/services/crossMachine/settings';

initDb();
updateCrossMachineSettings(true);
getDb().prepare("INSERT INTO workspaces (id,name,settings,created_at,updated_at) VALUES ('ws-target','Target',NULL,1,1)").run();
for (const id of ['ws-git', 'ws-folder']) {
  const cwd = path.join(process.env.MICHI_DATA_DIR!, id);
  fs.mkdirSync(cwd, { recursive: true });
  if (id === 'ws-git') execFileSync('git', ['init', '--quiet', cwd]);
  getDb().prepare('INSERT INTO workspaces (id,name,cwd,created_at,updated_at) VALUES (?,?,?,1,1)').run(id, id, cwd);
  writeDelegationPolicy(LOCAL_AGENT_OWNER_ID, { scope: 'workspace', workspaceId: id }, {
    profiles: { test: { runtimeId: 'test' } }, rules: [
      { taskClass: 'work', profile: 'test', access: 'full' },
      { taskClass: 'review', profile: 'test', access: 'read' },
      { taskClass: 'scoped', profile: 'test', access: 'folder', writable: ['docs'] },
    ],
  }, null);
}
const policy = { ...DEFAULT_PLATFORM_POLICY, categories: Object.fromEntries(Object.values(AgentPolicyCategory).map(key => [key, AgentPolicyDecision.Allow])) };
const completions = new Map<string, (outcome: AgentRunExecutionOutcome) => void>();
const executor: AgentRunExecutor = {
  async start(spec) {
    if (!spec.inheritedPermissions?.guarded) throw new Error('Peer work must inherit outside-content guards');
    return { completion: new Promise<AgentRunExecutionOutcome>(resolve => completions.set(spec.runId, resolve)), input: async () => {}, cancel: async () => {} };
  },
  async resume(spec, _token, emit) { return this.start(spec, emit); },
};
const repository = new AgentRunsRepository();
const coordinator = new AgentRunCoordinator({
  repository, definitions: { get: () => null }, capabilities: { assertRuntimeReady: () => {}, resolve: () => ({ version: 1, entries: [] }) },
  contexts: { snapshot: async input => input.manifest, cleanup: async () => {} },
  environments: { prepare: async input => ({ leaseId: `lease-${input.runId}`, ownerRunId: input.runId, access: 'read_only',
    snapshot: { version: 1, kind: 'shared_workspace', cwd: process.env.MICHI_DATA_DIR!, sourceWorkspaceId: input.workspaceId,
      snapshotHash: 'a'.repeat(64), createdAt: Date.now() },
    provenance: { version: 1, sourceRepositoryRoot: null, baseCommit: null, stagedPatchHash: null, unstagedPatchHash: null, untrackedFiles: [], skippedSensitivePaths: [] },
    buildChangeSet: async () => null, cleanup: async () => ({ removed: false }) }) },
  executor, workspaces: { resolve: () => ({ cwd: process.env.MICHI_DATA_DIR!, permissionPolicy: policy }) },
  notifier: { notify: async () => {} }, parentSink: { deliver: async () => 'delivered' }, resourceCleaner: { cleanup: async () => {} },
  platformPermissionPolicy: policy, instanceId: 'peer-test', maxRunTtlMs: 86_400_000,
});
configurePeerWork({
  runtimeIds: () => ['test', getAgentConfig().runtime], definitions: { getSpawnable: async () => null },
  runs: () => ({ spawn: input => coordinator.spawn(input), start: (owner, id) => { void coordinator.start(owner, id); },
    get: (owner, id) => repository.getRun(owner, id), cancel: (owner, id, reason) => coordinator.cancel(owner, id, reason),
    subscribe: (id, listener) => coordinator.events.subscribe(id, listener), stopReason: () => null,
    defaultCapabilities: () => ({ version: 1, entries: [] }) }),
});
writeDelegationPolicy(LOCAL_AGENT_OWNER_ID, { scope: 'workspace', workspaceId: 'ws-target' }, {
  profiles: { test: { runtimeId: 'test' } }, rules: [{ taskClass: 'research', profile: 'test', access: 'read' }],
}, null);
const scheduler = new ScheduledJobScheduler({ repository: new ScheduledJobsRepository(), events: new ScheduledJobEventBus(),
  workspaceExists: id => !!getWorkspace(id), runtimeExists: () => true,
  executor: { start: async () => { throw new Error('This fixture never runs a scheduled job'); } },
});
configureScheduledJobTools({ scheduler, isScheduledRunNode: () => false });
// The thread that holds a Run opens with this machine's default runtime, which the fixture does not register.
const inbound = { threadProfile: async () => ({ providerId: null, modelId: null, reasoning: null }) };
configurePeerInbound(inbound);
const app = express();
app.use(express.json());
app.get('/api/health', (_req, res) => res.json({ ok: true }));
app.post('/api/test/navigation', (req, res) => {
  getDb().prepare("UPDATE workspaces SET settings = ? WHERE id = 'ws-target'").run(JSON.stringify({ aiGlobalContext: req.body.enabled }));
  res.json({ ok: true });
});
app.post('/api/test/rewind', (req, res) => {
  getDb().prepare("UPDATE peer_inbound_requests SET state = 'approved' WHERE request_id = ?").run(req.body.requestId);
  res.json({ ok: true });
});
app.post('/api/test/recover', async (_req, res) => {
  configurePeerInbound(inbound);
  await resumePeerWrites();
  res.json({ ok: true });
});
app.post('/api/test/finish', (req, res) => {
  const complete = completions.get(req.body.runId);
  if (!complete) return res.status(409).json({ error: 'not running' });
  const resultBundle: ResultBundleV1 = { version: 1, status: 'completed', source: 'submitted',
    handoff: { conclusion: 'The target finished the research.', artifactsOrChanges: '', unresolvedIssues: '' }, artifacts: [], resourceMutations: [], externalActions: [] };
  complete({ status: 'completed', resultBundle });
  res.json({ ok: true });
});
app.use('/api', setupPeerRoutes());
const server = app.listen(0, '127.0.0.1', () => {
  const address = server.address();
  if (address && typeof address !== 'string') process.send?.({ port: address.port });
});
