/**
 * The guard and card pieces of update_user_instructions and edit_skill: a
 * change the user approves on a single-use card, made only by an ordinary,
 * non-temporary chat in a turn the user sent, and only in that same turn
 * once the card is answered.
 */
import { isAssistantNode } from '../assistant/identity';
import { requestAgentOwnerOrNull } from '../services/agentOwner';
import { isTemporaryChat } from '../services/memory/temporaryChat';
import { getNodeSessionBinding } from '../services/repository/ownership';
import { userSentRunningTurn } from '../services/turnGuard';
import type { HostApprovalResult } from './hostApproval';
import { declinedApprovalNext } from './singleUseApproval';
import { CodedToolError, codedErrorResult, jsonResult, type McpTextResult } from './tools/types';
import { OUTSIDE_CONTENT_LINE, activeTurnTrust, readOutsideContent } from '../services/turnTrust';

/** Identity comes from the runtime's session binding, never the tool arguments. */
export interface ChatEditCaller {
  ownerUserId?: string | null;
  workspaceId: string | null;
  nodeId: string | null;
  isAgentRun: boolean;
}

export interface ChatEditTurn { ownerUserId: string; nodeId: string; turnId: string | undefined }

export function requireChatEdit(caller: ChatEditCaller): ChatEditTurn {
  const ownerUserId = requestAgentOwnerOrNull(caller.ownerUserId);
  if (caller.isAgentRun || !caller.nodeId || !ownerUserId) {
    throw new CodedToolError('REFUSED', 'This change is available only in an ordinary chat.');
  }
  const binding = getNodeSessionBinding(caller.nodeId, caller.ownerUserId);
  if (!binding || binding.workspaceId !== caller.workspaceId || isAssistantNode(binding.nodeId)) {
    throw new CodedToolError('REFUSED', 'This change needs an ordinary conversation owned by the current user.');
  }
  if (!userSentRunningTurn(binding.nodeId)) {
    throw new CodedToolError('REFUSED', 'This change is available only in a conversation turn sent by the user.');
  }
  if (isTemporaryChat(binding.nodeId)) {
    throw new CodedToolError('REFUSED', 'This is a temporary chat; its content cannot be saved for other conversations.');
  }
  return { ownerUserId, nodeId: binding.nodeId, turnId: activeTurnTrust(binding.nodeId)?.turnId };
}

/** After the card: the guard again, and still the turn that asked (a card can wait for minutes). */
export function requireSameChatEditTurn(caller: ChatEditCaller, asked: ChatEditTurn): void {
  const now = requireChatEdit(caller);
  if (now.nodeId !== asked.nodeId || now.turnId !== asked.turnId) {
    throw new CodedToolError('REFUSED', 'The turn that asked ended while the card was open; nothing was changed.');
  }
}

export function chatEditNote(nodeId: string): string[] {
  return readOutsideContent(nodeId) ? [OUTSIDE_CONTENT_LINE] : [];
}

export function quotedChangeText(text: string): string {
  return `“${text}”`;
}

export function declinedChatEdit(approval: Exclude<HostApprovalResult, { approved: true }>): McpTextResult {
  if (approval.reason === 'unavailable') {
    return codedErrorResult('APPROVAL_UNAVAILABLE', 'This runtime cannot ask the user for approval; nothing was changed.');
  }
  return jsonResult({
    status: 'declined',
    next: declinedApprovalNext(approval.reason, 'nothing was changed'),
  });
}

export function chatEditConflict(): McpTextResult {
  return { ...jsonResult({ status: 'conflict', next: 'The saved value changed while the card was open; nothing was changed. Ask again only if the user still wants the change.' }), isError: true };
}
