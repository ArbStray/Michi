import type { ApprovalCall, ChatStreamEvent, DurableTurnSnapshot } from 'michi-shared';
import { botApprovals, permissionInteractionId, type BotApprovalService } from '../services/bots/approvals';
import { botBinding } from './botSession';
import { getWorkspace } from '../services/dbRepository';

type Source = { nodeId: string; ownerUserId: string | null; turnId: string; snapshot?: DurableTurnSnapshot };

/** One capture boundary for native permissions and host approval-marked questions. */
export function bindBotApproval(source: Source, event: ChatStreamEvent, service: BotApprovalService = botApprovals): void {
  if (!['permission_request', 'permission_resolved', 'user_input_request', 'user_input_resolved'].includes(event.event)) return;
  const caller = botBinding(source.nodeId, source.ownerUserId, service.services);
  if (caller?.role !== 'task' || !caller.task) return;
  const owner = caller.ownerUserId;
  if (event.event === 'permission_resolved' || event.event === 'user_input_resolved') {
    service.resolved(owner, source.nodeId, source.turnId, event.data.requestId,
      event.event === 'permission_resolved' ? 'permission' : 'user_input');
    return;
  }
  if (event.event !== 'permission_request' && event.event !== 'user_input_request') return;
  const host = event.event === 'user_input_request';
  const question = host ? event.data.questions[0] : undefined;
  if (host && (!question?.approval || event.data.questions.length !== 1)) return;
  const call: ApprovalCall | undefined = event.event === 'permission_request' ? event.data.call : question?.approval?.call;
  const toolCallId = event.event === 'permission_request' ? event.data.toolCallId : undefined;
  const tool = toolCallId ? source.snapshot?.assistantMessage.toolCalls.find(tool => tool.id === toolCallId) : undefined;
  let input = call?.input;
  if (input === undefined && tool?.inputJson) {
    try { input = JSON.parse(tool.inputJson); } catch { /* Unreadable input cannot qualify for local approval. */ }
  }
  const obj = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  const cwd = call?.cwd ?? (typeof obj.cwd === 'string' ? obj.cwd : undefined)
    ?? getWorkspace(caller.workspaceId)?.cwd ?? '';
  const command = typeof obj.command === 'string' ? obj.command
    : typeof input === 'string' ? input
    : input !== undefined ? JSON.stringify(input) ?? '' : event.event === 'permission_request' ? event.data.detail ?? '' : question?.question ?? '';
  const id = event.event === 'permission_request'
    ? event.data.interactionId ?? permissionInteractionId(source.turnId, event.data.requestId) : event.data.interactionId;
  if (!id) return;
  service.capture(caller, {
    id, turnId: source.turnId, requestId: event.data.requestId, channel: host ? 'user_input' : 'permission',
    action: { toolName: call?.toolName ?? 'unknown', input, command, cwd, ...(call?.kind ? { kind: call.kind } : {}),
      ...(host ? { questions: event.data.questions } : {}) },
    options: event.event === 'permission_request' ? event.data.options : [
      { optionId: question!.approval!.decline, name: question!.approval!.decline, kind: 'reject_once' },
      { optionId: question!.approval!.approve, name: question!.approval!.approve, kind: 'allow_once' },
    ],
  });
}

export function endBotApprovalTurn(source: Source): void {
  const caller = botBinding(source.nodeId, source.ownerUserId);
  if (caller) botApprovals.turnEnded(caller.ownerUserId, source.nodeId, source.turnId);
}
