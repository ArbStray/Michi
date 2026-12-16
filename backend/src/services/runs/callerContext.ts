import {
  delegationAccessOf,
  delegationAccessIsLegacyWrite,
  delegationAccessRank,
  delegationAccessTakesFolders,
  defaultDelegationAccess,
  delegationGrantWithin,
  readWritableFolders,
  resolveDelegationProfile,
  type DelegationAccess,
  type AgentRunDelegationV1,
  type DelegationPolicyV1,
  type DelegationProfileV1,
  type DelegationRuleV1,
  type ParentInvocationAnchorV1,
} from 'michi-shared';
import type { ActiveTurnResolver, AgentRunCaller } from '../../agents/agentRunInvocation';
import type { ParentPermissionPort } from '../../agents/runs/parentPermissionSnapshot';
import type { AgentRunRepositoryPort } from '../../agents/runs/ports';
import { isGitWorkspaceSync } from '../../agents/gitWorkspace';
import { workspaceOwnerMatches } from '../agentOwner';
import { getNodeWorkspaceId } from '../repository/ownership';
import { getWorkspace } from '../repository/workspaces';

/** The stored folder of the caller's workspace. */
export function callerWorkspaceCwd(ownerUserId: string, workspaceId: string): string | null {
  const workspace = getWorkspace(workspaceId, ownerUserId);
  return workspace && workspaceOwnerMatches(workspace.owner_user_id ?? null, ownerUserId) ? workspace.cwd ?? null : null;
}

/** Whether the folder of a chat's workspace is a Git repository; null when the workspace has no folder. */
export function chatWorkspaceIsGit(ownerUserId: string, nodeId: string): boolean | null {
  const workspaceId = getNodeWorkspaceId(nodeId);
  const cwd = workspaceId ? callerWorkspaceCwd(ownerUserId, workspaceId) : null;
  return cwd ? isGitWorkspaceSync(cwd) : null;
}

// The coordinator applies this intersection when it snapshots the saved or ephemeral definition.
export { intersectPermissionPolicies as resolveCeiling } from '../../agents/runs/effectivePermissionPolicy';

/** Resolve the durable parent from the server's session binding and active turn. */
export async function resolveCaller(
  caller: AgentRunCaller, turns: ActiveTurnResolver, runtimeToolCallId: string | null,
): Promise<{ ownerUserId: string; workspaceId: string; anchor: ParentInvocationAnchorV1 }> {
  const { ownerUserId, workspaceId } = caller;
  if (caller.kind === 'agent_run') {
    return {
      ownerUserId, workspaceId,
      anchor: {
        parentRunId: caller.parentRunId, parentAttemptId: caller.parentAttemptId,
        parentNodeId: null, parentTurnId: null, parentMessageId: null, parentToolCallId: runtimeToolCallId,
      },
    };
  }
  const active = await turns.resolve({
    ownerUserId, workspaceId, parentNodeId: caller.parentNodeId,
    runtimeSessionId: caller.runtimeSessionId ?? null, runtimeToolCallId,
  });
  if (!active?.turnId || !active.messageId) throw new Error('active Parent turn is not durably anchored');
  return {
    ownerUserId, workspaceId,
    anchor: {
      parentRunId: null, parentAttemptId: null, parentNodeId: caller.parentNodeId,
      parentTurnId: active.turnId, parentMessageId: active.messageId, parentToolCallId: runtimeToolCallId ?? active.toolCallId,
    },
  };
}

type ExecutorTarget = { taskClass: string } | { profile: string } | DelegationProfileV1;
type PolicySource = Pick<AgentRunDelegationV1, 'scope' | 'scopeId' | 'revision' | 'taskClass' | 'profileName'>;
type ExecutorProfileResolution =
  | ({ ok: true; profile: DelegationProfileV1; source: PolicySource | null } & Pick<DelegationRuleV1, 'access' | 'writable' | 'worktreeBase' | 'when'>)
  | { ok: false; message: string; fix: string };

/** A taskClass supplies its rule's access and worktree base. Profiles and explicit runtimes default to read-only. */
export function resolveExecutorProfile(policy: DelegationPolicyV1 | null, target: ExecutorTarget): ExecutorProfileResolution {
  if ('runtimeId' in target) return { ok: true, profile: target, access: 'read', source: null };
  if (!policy) return { ok: false, message: 'this chat has no delegation policy',
    fix: 'Propose one with propose_delegation_policy, or write the runtime out, such as {"runtime": "codex"}; if the user turned delegation off in Settings, do the work yourself' };
  const resolved = resolveDelegationProfile(policy, target);
  if (!resolved.ok) return resolved;
  const { profile, rule, profileName } = resolved;
  return {
    ok: true, profile, access: rule?.access ?? 'read', ...(rule?.writable ? { writable: rule.writable } : {}), worktreeBase: rule?.worktreeBase, when: rule?.when,
    source: { scope: policy.scope, scopeId: policy.scopeId, revision: policy.revision, taskClass: rule?.taskClass ?? null, profileName },
  };
}

/**
 * The ceiling of a spawn_agent call that names a profile: the highest access
 * a rule of the policy gives that profile (an unnarrowed one before a
 * narrowed one of the same tier), read when no rule names it. Such a call
 * reads unless it asks for more (profileSpawnGrant).
 */
export function profileSpawnCeiling(policy: DelegationPolicyV1, profileName: string): Pick<DelegationRuleV1, 'access' | 'writable' | 'worktreeBase'> {
  let best: DelegationRuleV1 | null = null;
  for (const rule of policy.rules) {
    if (rule.profile !== profileName) continue;
    const rank = delegationAccessRank(rule.access) - (rule.writable ? 0.5 : 0);
    if (!best || rank > delegationAccessRank(best.access) - (best.writable ? 0.5 : 0)) best = rule;
  }
  return best ? { access: best.access, ...(best.writable ? { writable: best.writable } : {}), ...(best.worktreeBase ? { worktreeBase: best.worktreeBase } : {}) } : { access: 'read' };
}

/** A profile spawn's grant: read when it names no access, else what it asks within profileSpawnCeiling. */
export function profileSpawnGrant(args: Record<string, unknown>, policy: DelegationPolicyV1, profileName: string, workspaceIsGit: boolean): ReturnType<typeof requestedDelegationGrant> {
  if (args.access === undefined && args.writable === undefined) return { ok: true, access: 'read' };
  return requestedDelegationGrant(args, profileSpawnCeiling(policy, profileName), workspaceIsGit);
}

/** Resolve placement and folders, then check the grant against the matched rule (or read ceiling). */
export function requestedDelegationGrant(args: Record<string, unknown>, ceiling: Pick<DelegationRuleV1, 'access' | 'writable'>, workspaceIsGit: boolean):
  | { ok: true; access: DelegationAccess; writable?: string[] }
  | { ok: false; message: string; fix: string } {
  const access = args.access === undefined || delegationAccessIsLegacyWrite(args.access)
    ? defaultDelegationAccess(ceiling.access, workspaceIsGit) : delegationAccessOf(args.access);
  if (!access) return { ok: false, message: 'unknown delegation access', fix: 'Pass access "read", "worktree", "folder", or "full"' };
  if (access === 'worktree' && !workspaceIsGit) {
    return { ok: false, message: 'worktree access requires a Git workspace', fix: 'Pass folder, or leave access out' };
  }
  if (args.writable !== undefined && !delegationAccessTakesFolders(access)) {
    return { ok: false, message: 'writable narrows worktree or folder access only', fix: 'Leave writable out or pass access "worktree" or "folder"' };
  }
  const writable = delegationAccessTakesFolders(access) ? (args.writable === undefined ? ceiling.writable : args.writable) : undefined;
  const folders = writable === undefined ? undefined : readWritableFolders(writable);
  if (folders && !folders.ok) return folders;
  const grant = { access, ...(folders?.ok ? { writable: folders.folders } : {}) };
  if (!delegationGrantWithin(grant, ceiling)) {
    const allowed = ceiling.access + (ceiling.writable ? ` in ${ceiling.writable.join(', ')}` : '');
    return { ok: false, message: `the delegation policy allows at most ${allowed}`, fix: `Pass access at most ${allowed}` };
  }
  return { ok: true, ...grant };
}

export function callerPermissionPort(repository: Pick<AgentRunRepositoryPort, 'getRun'>): Required<ParentPermissionPort> {
  return {
    getRunEffectivePolicy: (owner, runId) => repository.getRun(owner, runId)?.effectiveDefinition.permissionPolicy ?? null,
    // Spawning from an Ask chat is the consent point; the grant sets where a Run may write.
    // Ask, Trust and YOLO chats all supply the workspace ceiling already resolved for this spawn.
    getChatEffectivePolicy: (_owner, _workspace, _node, workspacePolicy) => workspacePolicy,
  };
}
