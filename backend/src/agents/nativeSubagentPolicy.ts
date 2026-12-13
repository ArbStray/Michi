import type { DelegationPolicyV1 } from 'michi-shared';
import type { NativeSubagentPolicy, RuntimeSessionOwner } from 'michi-runtime';
import { requestAgentOwnerOrNull } from '../services/agentOwner';
import { customAgentsFeature } from '../services/customAgentsFeatureGate';
import { effectiveDelegationPolicyForChat } from '../services/delegationPolicies';
import { log } from '../services/logger';
import { runningTurnAgentRuns, scheduledSubagentRefusal, type ScheduledTurnAgentRuns } from '../services/scheduledJobs/agentRuns';
import { chatNodeOf } from './ownerMapping';
import { assistantPurposeOf, isAssistantNode } from '../assistant/identity';

const ALLOW: NativeSubagentPolicy = { mode: 'allow' };

/**
 * Michi's own conversation (V) does not run subagents (owner 2026-12-08):
 * work that takes more than a quick look goes into a conversation of its
 * own, which V starts with start_conversation and follows.
 */
export const ASSISTANT_SUBAGENT_REDIRECT = 'Your own subagent tool is off in Michi\'s conversation. '
  + 'Start work that changes files, runs a series of commands or takes many steps in a conversation of its own with start_conversation, '
  + 'in the workspace it belongs to, with a self-contained first message. Answer questions and quick lookups yourself.';

/** Whether a node is Michi's own conversation (V), not a check-in or an ordinary chat. Never throws: unreadable is not V. */
function isAssistantMainNode(nodeId: string): boolean {
  try {
    return isAssistantNode(nodeId) && assistantPurposeOf(nodeId) === 'main';
  } catch {
    return false;
  }
}

/** Why the runtime's own subagent tool was refused, and the spawn_agent calls to make instead. */
function redirectMessage(policy: DelegationPolicyV1): string {
  const classes = policy.rules.map((rule) => `${rule.taskClass}${rule.when ? ` (${rule.when})` : ''}`).join('; ');
  const example = JSON.stringify({ taskClass: policy.rules[0]?.taskClass, task: '<a self-contained task>' });
  return `Your own subagent tool is off in this chat: its delegation policy (the ${policy.scope} setting) uses Michi's Agent Runs. `
    + `For long or parallel work, call spawn_agent ${example} instead, with one of these task classes: ${classes}. Handle quick tasks, unclassified work and tasks needing this session’s access yourself.`;
}

/**
 * The host port PermissionPolicyPort.nativeSubagentPolicy: a scheduled job's
 * turn whose subagents are refused (services/scheduledJobs/agentRuns.ts)
 * has Claude's Agent/Task refused with the reason, whether Agent Runs are on
 * or not; a chat whose delegation policy says redirect has it refused with
 * the spawn_agent calls to make; Michi's own conversation (V) has it
 * refused with start_conversation to use instead, whatever the policy or
 * the Agent Runs setting; every other call is allowed. The policy's
 * redirect holds only while Agent Runs are on, since without them there is
 * no spawn_agent to point to. A job's turn that asks has the call ask
 * (permissionPolicy.forcedChatDecision).
 */
export function createNativeSubagentPolicy(deps: {
  isEnabled?: () => boolean;
  policyFor?: (ownerUserId: string, nodeId: string) => DelegationPolicyV1 | null;
  scheduledTurn?: (nodeId: string) => ScheduledTurnAgentRuns | null;
  assistantMain?: (nodeId: string) => boolean;
} = {}): (owner: RuntimeSessionOwner, ownerUserId?: string | null) => NativeSubagentPolicy {
  const isEnabled = deps.isEnabled ?? (() => customAgentsFeature.isEnabled());
  const policyFor = deps.policyFor ?? effectiveDelegationPolicyForChat;
  const scheduledTurn = deps.scheduledTurn ?? runningTurnAgentRuns;
  const assistantMain = deps.assistantMain ?? isAssistantMainNode;
  return (owner, ownerUserId) => {
    const nodeId = chatNodeOf(owner);
    const scheduled = nodeId === undefined ? null : scheduledTurn(nodeId);
    if (scheduled?.decision === 'refuse') return { mode: 'redirect', message: scheduledSubagentRefusal(scheduled) };
    if (nodeId !== undefined && assistantMain(nodeId)) return { mode: 'redirect', message: ASSISTANT_SUBAGENT_REDIRECT };
    const user = requestAgentOwnerOrNull(ownerUserId);
    if (nodeId === undefined || !user || !isEnabled()) return ALLOW;
    try {
      const policy = policyFor(user, nodeId);
      return policy?.nativeSubagents === 'redirect' && policy.rules.length ? { mode: 'redirect', message: redirectMessage(policy) } : ALLOW;
    } catch (error) {
      log.warn('chat', 'delegation policy unreadable; native subagent allowed', { nodeId, error: error instanceof Error ? error.message : String(error) });
      return ALLOW;
    }
  };
}

export const nativeSubagentPolicy = createNativeSubagentPolicy();
