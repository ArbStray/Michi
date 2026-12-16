import './isolatedConfigDir';
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentDefinitionStatus, type CreateAgentDefinitionRequestV1, type RuntimeProfileV1 } from 'michi-shared';
import { initDb, closeDb, getDb } from '../src/services/db';
import { saveWorkspace, saveTree, saveNode } from '../src/services/dbRepository';
import { AgentCapabilityCatalog } from '../src/services/agentCapabilityCatalog';
import { AgentDefinitionService } from '../src/services/agentDefinitionService';
import { LOCAL_AGENT_OWNER_ID } from '../src/services/agentOwner';
import { configureCustomAgentEditTool, customAgentEditTool } from '../src/agents/customAgentEditTool';
import type { HostApprovalRequest, HostApprovalResult } from '../src/agents/hostApproval';
import { activeTurnRow } from './helpers/checkinNodes';

const NODE = 'node-agents';
const OWNER = LOCAL_AGENT_OWNER_ID;
const caller = { ownerUserId: null, workspaceId: 'ws', nodeId: NODE, isAgentRun: false };
const text = (result: { content: { text: string }[] }) => result.content[0]!.text;
const codeOf = (result: { content: { text: string }[] }) => /^([A-Z_]+):/.exec(text(result))?.[1];
const RUNTIME: RuntimeProfileV1 = { version: 1, runtimeId: 'pi', modelId: 'model-a' };
const LIMITS = { maxDelegationDepth: 0, maxConcurrentRuns: 1, maxWallTimeMs: 600_000, maxAttempts: 1 };

function card(answer: HostApprovalResult, during?: () => void) {
  const shown: HostApprovalRequest[] = [];
  const approve = async (request: HostApprovalRequest) => { shown.push(request); during?.(); return answer; };
  return { shown, approve };
}
const approved = (during?: () => void) => card({ approved: true }, during);

let service: AgentDefinitionService;
let enabled = true;
const edit = (args: Record<string, unknown>, approve: ReturnType<typeof card>['approve'], who = caller) => customAgentEditTool(who, args, approve);

/** A definition saved by hand (the routes), as the user may have made it. */
function seed(overrides: Partial<CreateAgentDefinitionRequestV1> = {}) {
  return service.create(OWNER, {
    version: 1, scope: 'workspace', workspaceId: 'ws', name: 'Seeded', description: '', instructions: '',
    runtimeProfile: RUNTIME, fallbackChain: [], toolRefs: [], skillRefs: [], mcpServerRefs: [],
    permissionPolicy: { version: 1, preset: 'research', categories: {}, ...LIMITS },
    contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true, allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 10_000 },
    defaultRunTtlMs: null, ...overrides,
  });
}

before(() => {
  initDb();
  saveWorkspace({ id: 'ws', name: 'Agents', cwd: '/tmp', created_at: 1, updated_at: 1, settings: null });
  saveWorkspace({ id: 'ws-other', name: 'Other', cwd: '/tmp', created_at: 1, updated_at: 1, settings: null });
  saveTree({ id: 'tree', workspace_id: 'ws', root_node_id: NODE, last_active_at: 1, created_at: 1 });
  saveNode({ id: NODE, workspace_id: 'ws', tree_id: 'tree', kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
});
after(() => { configureCustomAgentEditTool(null); closeDb(); });
let turns = 0;
beforeEach(() => {
  turns += 1;
  getDb().prepare("UPDATE turns SET status = 'done' WHERE node_id = ?").run(NODE);
  activeTurnRow(NODE, `turn-${turns}`, `a-${turns}`);
  getDb().prepare('DELETE FROM agent_definitions').run();
  const catalog = new AgentCapabilityCatalog([{ list: () => [] }], () => true);
  service = new AgentDefinitionService({
    capabilityCatalog: catalog,
    runtimeReadiness: { validate: (profile) => { if (profile.runtimeId === 'missing') throw new Error('runtime missing is not available'); } },
  });
  enabled = true;
  configureCustomAgentEditTool({ definitions: service, isEnabled: () => enabled });
});

describe('edit_custom_agent', () => {
  test('creates a draft for this workspace after the card, reading only by default, and lists it without one', async () => {
    const { shown, approve } = approved();
    const result = await edit({ action: 'create', fields: { name: 'Reviewer', instructions: 'Review the diff.', runtimeProfile: RUNTIME } }, approve);
    const { status, agentId } = JSON.parse(text(result));
    assert.equal(status, 'created');
    const saved = service.get(OWNER, agentId)!;
    assert.equal(saved.workspaceId, 'ws');
    assert.equal(saved.status, AgentDefinitionStatus.Draft);
    assert.equal(saved.permissionPolicy?.preset, 'research');
    assert.equal(shown.length, 1);
    assert.equal(shown[0]!.title, 'Create agent “Reviewer”?');
    assert.ok(shown[0]!.lines.includes('Used in: this workspace'));
    assert.ok(shown[0]!.lines.some((line) => line.startsWith('Permissions: read allow') && line.includes('write files deny, run shell commands deny, external actions deny')));
    assert.equal(shown[0]!.lines.at(-1), 'Instructions: “Review the diff.”');
    const listed = JSON.parse(text(await edit({ action: 'list' }, approve))).definitions;
    assert.deepEqual(listed.map((definition: { id: string }) => definition.id), [agentId]);
    assert.equal(shown.length, 1, 'list asks nothing');
  });

  test('refuses without a card any change that lets Runs write files, run shell commands or act outside without asking', async () => {
    const { shown, approve } = approved();
    const policy = (preset: 'build' | 'research', categories = {}) => ({ version: 1, preset, categories, ...LIMITS });
    for (const permissionPolicy of [null, policy('build'), policy('research', { shell_exec: 'allow' }), policy('build', { filesystem_write: 'ask' })]) {
      assert.equal(codeOf(await edit({ action: 'create', fields: { name: 'Builder', runtimeProfile: RUNTIME, permissionPolicy } }, approve)), 'REFUSED');
    }
    const asking = policy('build', { filesystem_write: 'ask', shell_exec: 'ask', external_action: 'deny' });
    assert.equal(JSON.parse(text(await edit({ action: 'create', fields: { name: 'Builder', runtimeProfile: RUNTIME, permissionPolicy: asking } }, approve))).status, 'created');
    const reader = await seed();
    assert.equal(codeOf(await edit({ action: 'update', agentId: reader.id, fields: { permissionPolicy: policy('build') } }, approve)), 'REFUSED');
    assert.equal(service.get(OWNER, reader.id)!.permissionPolicy?.preset, 'research');
    assert.equal(shown.length, 1, 'only the asking policy reached a card');
    // A definition the user already let write keeps that; editing its other fields asks as any change does.
    const builder = await seed({ name: 'Hand-made', permissionPolicy: null });
    assert.equal(JSON.parse(text(await edit({ action: 'update', agentId: builder.id, fields: { description: 'Builds things.' } }, approve))).status, 'updated');
    assert.deepEqual(shown.at(-1)!.lines, ['Description: “” → “Builds things.”']);
  });

  test('a declined card, or a definition changed while it was open, changes nothing', async () => {
    const reader = await seed();
    assert.equal(JSON.parse(text(await edit({ action: 'update', agentId: reader.id, fields: { name: 'Renamed' } }, card({ approved: false, reason: 'declined' }).approve))).status, 'declined');
    assert.equal(codeOf(await edit({ action: 'delete', agentId: reader.id }, card({ approved: false, reason: 'unavailable' }).approve)), 'APPROVAL_UNAVAILABLE');
    const changed = await edit({ action: 'update', agentId: reader.id, fields: { name: 'Renamed' } },
      approved(() => { void service.update(OWNER, reader.id, { version: 1, expectedRevision: reader.revision, description: 'Elsewhere.' }); }).approve);
    assert.equal(changed.isError, true);
    assert.equal(JSON.parse(text(changed)).status, 'conflict');
    const now = service.get(OWNER, reader.id)!;
    assert.equal(now.name, 'Seeded');
    assert.equal(now.description, 'Elsewhere.');
    // Delete takes no revision: the card's snapshot is what guards it.
    const deleted = await edit({ action: 'delete', agentId: reader.id },
      approved(() => { void service.update(OWNER, reader.id, { version: 1, expectedRevision: now.revision, name: 'Kept' }); }).approve);
    assert.equal(JSON.parse(text(deleted)).status, 'conflict');
    assert.equal(service.get(OWNER, reader.id)?.name, 'Kept');
  });

  test('enables after the card once it can run, disables and deletes', async () => {
    const { shown, approve } = approved();
    const blocked = await seed({ name: 'Blocked', runtimeProfile: { version: 1, runtimeId: 'missing' } });
    assert.equal(codeOf(await edit({ action: 'enable', agentId: blocked.id }, approve)), 'BLOCKED');
    assert.equal(shown.length, 0, 'no card for an agent that cannot be enabled');
    const reader = await seed();
    assert.equal(JSON.parse(text(await edit({ action: 'enable', agentId: reader.id }, approve))).status, 'enabled');
    assert.equal(service.get(OWNER, reader.id)!.status, AgentDefinitionStatus.Enabled);
    assert.equal(JSON.parse(text(await edit({ action: 'enable', agentId: reader.id }, approve))).status, 'unchanged');
    assert.equal(JSON.parse(text(await edit({ action: 'disable', agentId: reader.id }, approve))).status, 'disabled');
    assert.equal(JSON.parse(text(await edit({ action: 'delete', agentId: reader.id }, approve))).status, 'deleted');
    assert.equal(service.get(OWNER, reader.id), null);
    assert.deepEqual(shown.map((request) => request.title), ['Enable agent “Seeded”?', 'Disable agent “Seeded”?', 'Delete agent “Seeded”?']);
    assert.equal(shown.at(-1)!.presentation?.danger, true);
  });

  test('only an ordinary chat with Agent Runs on reaches this workspace’s and global definitions', async () => {
    const { shown, approve } = approved();
    const elsewhere = await seed({ workspaceId: 'ws-other' });
    assert.equal(codeOf(await edit({ action: 'delete', agentId: elsewhere.id }, approve)), 'NOT_FOUND');
    assert.equal(codeOf(await edit({ action: 'list' }, approve, { ...caller, isAgentRun: true })), 'REFUSED');
    enabled = false;
    assert.equal(codeOf(await edit({ action: 'list' }, approve)), 'UNAVAILABLE');
    enabled = true;
    assert.equal(codeOf(await edit({ action: 'create', fields: { name: 'X', runtimeProfile: RUNTIME, workspaceId: 'ws-other' } }, approve)), 'INVALID_ARGUMENT');
    assert.equal(JSON.parse(text(await edit({ action: 'create', fields: { name: 'Everywhere', scope: 'global', runtimeProfile: RUNTIME } }, approve))).status, 'created');
    assert.equal(service.list(OWNER, 'ws-other').find((definition) => definition.name === 'Everywhere')?.workspaceId, null);
    assert.equal(service.get(OWNER, elsewhere.id)?.workspaceId, 'ws-other');
    assert.equal(shown.length, 1);
  });
});
