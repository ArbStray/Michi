/** Target-owned Run resolution. The peer supplies a task and selectors, never execution policy. */
import {
  AgentRunCompletionMode, delegationAccessWrites, effectiveDelegationPolicy, runtimeShortLabel,
  type AgentDefinitionDtoV1, type DelegationAccess, type ExecutionEnvironmentRequestV1, type ParentInvocationAnchorV1, type PeerRunArgsV1,
} from 'michi-shared';
import { spawnAgentRequest } from '../../agents/spawnAgentRequest';
import { isGitWorkspaceSync } from '../../agents/gitWorkspace';
import { DEFAULT_PLATFORM_POLICY } from '../../agents/runs/effectivePermissionPolicy';
import { policyNeedsFilesystemWrite } from '../../agents/runs/executionEnvironment';
import type { SpawnCoordinatedRunInput } from '../../agents/runs/ports';
import type { WorkflowAgentRunsPort } from '../workflows/executors/runExecutor';
import { delegatedPermissionPolicy, roleEnvironment } from '../workflows/roles';
import { requestedDelegationGrant } from '../runs/callerContext';
import { getAgentConfig, resolveRuntimeProfile } from '../agentConfig';
import { getRuntime } from '../../agents/registry';
import { readDelegationPolicy } from '../delegationPolicies';
import { getWorkspace } from '../dbRepository';
import { LOCAL_AGENT_OWNER_ID } from '../agentOwner';

/**
 * Where a Run with a grant of at most folder writes (agentId and the default Run): worktree in
 * its own worktree, folder in place, read nowhere. full comes only from a rule of the target's
 * delegation policy (taskClass, profile), which spawnAgentRequest resolves.
 */
function grantEnvironment(access: DelegationAccess, writable?: string[]): ExecutionEnvironmentRequestV1 {
  if (!delegationAccessWrites(access)) return roleEnvironment('read-only', 'none');
  return roleEnvironment('write', access === 'worktree' ? 'worktree' : 'none', undefined, writable);
}

interface PeerWorkServices {
  runs(): WorkflowAgentRunsPort | null;
  runtimeIds(): readonly string[];
  definitions: { getSpawnable(owner: string, id: string, workspace: string): Promise<AgentDefinitionDtoV1 | null> };
}
let services: PeerWorkServices | null = null;
export function configurePeerWork(next: PeerWorkServices | null): void { services = next; }
export function peerRuns(): WorkflowAgentRunsPort | null { return services?.runs() ?? null; }

/**
 * The Run another machine asks for, as this machine's policy resolves it: a delegated Run of
 * the turn Michi writes to hold it (`anchor`: that thread, turn and reply), detached, with
 * the guarded Ask permissions of outside content (outsideSourced).
 */
export async function resolvePeerRun(workspaceId: string, task: string, title: string, args: PeerRunArgsV1, anchor: ParentInvocationAnchorV1) {
  const port = peerRuns();
  if (!services || !port) throw new Error('Agent Runs are not available on this machine.');
  const workspace = getWorkspace(workspaceId);
  if (!workspace) throw new Error('Workspace not found.');
  const owner = LOCAL_AGENT_OWNER_ID;
  const policy = effectiveDelegationPolicy({
    workspace: readDelegationPolicy(owner, { scope: 'workspace', workspaceId }) ?? null,
    user: readDelegationPolicy(owner, { scope: 'user' }) ?? null,
  });
  const targets = [args.taskClass, args.profile, args.agentId].filter(value => value !== undefined);
  if (targets.length > 1) throw new Error('Name only one of taskClass, profile or agentId.');
  const workspaceIsGit = !!workspace.cwd && isGitWorkspaceSync(workspace.cwd);
  let selected: Record<string, unknown> = { ...args };
  let runtimeId: string;
  let saved: AgentDefinitionDtoV1 | null = null;
  if (args.agentId) {
    saved = await services.definitions.getSpawnable(owner, args.agentId, workspaceId);
    if (!saved) throw new Error('Enabled Agent Definition not found in this workspace.');
    runtimeId = saved.runtimeProfile.runtimeId;
    const savedPolicy = saved.permissionPolicy ?? DEFAULT_PLATFORM_POLICY;
    const writes = policyNeedsFilesystemWrite(savedPolicy);
    const grant = requestedDelegationGrant(args as Record<string, unknown>, { access: writes ? 'folder' : 'read' }, workspaceIsGit);
    if (!grant.ok) throw new Error(writes ? grant.message : 'This agent allows read access only.');
    selected = { agentId: args.agentId, permissionRestriction: delegatedPermissionPolicy(delegationAccessWrites(grant.access), policy?.limits),
      environment: grantEnvironment(grant.access, grant.writable) };
  } else if (!targets.length) {
    runtimeId = getAgentConfig().runtime;
    const runtime = getRuntime(runtimeId);
    const profile = resolveRuntimeProfile(runtimeId, runtime?.capabilities.providerModels ?? false);
    const grant = requestedDelegationGrant(args as Record<string, unknown>, { access: 'read' }, workspaceIsGit);
    if (!grant.ok) throw new Error(grant.message);
    selected = { ephemeralDefinition: { name: title, runtimeProfile: { runtimeId, ...profile } },
      permissionRestriction: delegatedPermissionPolicy(false, policy?.limits), environment: grantEnvironment(grant.access) };
  } else runtimeId = '';
  const resolved = spawnAgentRequest({ ...selected, task, title, completionMode: AgentRunCompletionMode.Detach }, {
    workspaceId, anchor, chat: true, policy, workspaceIsGit,
    defaultCapabilities: (runtime, writes) => port.defaultCapabilities(owner, workspaceId, runtime, writes),
  });
  runtimeId = saved?.runtimeProfile.runtimeId ?? resolved.request.ephemeralDefinition?.runtimeProfile.runtimeId ?? runtimeId;
  if (!services.runtimeIds().includes(runtimeId)) throw new Error(`The ${runtimeId} Run runtime is not enabled on this machine.`);
  const { agentId, ...request } = resolved.request;
  const input: Omit<SpawnCoordinatedRunInput, 'operationId' | 'fixedRunId'> = {
    ...request, ownerUserId: owner, definitionId: agentId, delegation: resolved.delegation, outsideSourced: true,
  };
  const env = request.environment;
  const writes = env.kind === 'git_worktree' || (env.kind === 'shared_workspace' && env.access === 'read_write');
  const access = !writes ? 'Read only' : env.kind === 'git_worktree' ? 'Writes in its own worktree'
    : env.reach === 'machine' ? 'Writes on this machine' : 'Writes in the workspace folder';
  return { input, runtimeId, definitionRevision: saved?.revision ?? null, traits: [access, runtimeShortLabel(runtimeId) ?? runtimeId] };
}
