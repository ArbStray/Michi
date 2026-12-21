import { clipCodePoints, type ChatStreamEvent } from 'michi-shared';
import { botServices, type BotServices } from '../services/bots';
import { resolveBotCaller } from './botTools';
import { botNodeOwner } from '../services/bots/nodeRows';
import { recordBotTaskChoice } from '../services/bots/taskLifecycle';
import { LOCAL_AGENT_OWNER_ID } from '../services/agentOwner';

/** Called after durable interaction stamping and before the card is broadcast. */
export function bindBotUserInput(
  source: { nodeId: string; ownerUserId: string | null },
  event: ChatStreamEvent,
  services: BotServices = botServices,
): void {
  if (event.event !== 'user_input_request' && event.event !== 'user_input_resolved') return;
  const caller = resolveBotCaller(source, services);
  if (caller?.role !== 'task' || !caller.task) return;
  const requestId = event.data.interactionId;
  if (!requestId) return;
  const task = services.tasks.get(caller.ownerUserId, caller.task);
  if (!task || task.botId !== caller.botId) return;
  if (event.event === 'user_input_request') {
    if (event.data.questions.some(question => question.approval)) return;
    if (task.request || ['done', 'failed', 'stopped'].includes(task.state)) return;
    services.steps.waitOn(caller.ownerUserId, caller.task, requestId);
    services.tasks.transition(caller.ownerUserId, caller.task, {
      state: 'waiting_user', by: 'system',
      request: { id: requestId, kind: 'choice', short: clipCodePoints(event.data.questions[0]?.question ?? '', 30),
        since: event.data.observedAt ?? Date.now() },
    });
  } else {
    if (task.request?.kind === 'approval') return;
    // The runtime may replay a resolution, or resolve an older card after a
    // newer one was shown. Only the task's current durable card can move it.
    if (task.state !== 'waiting_user' || task.request?.id !== requestId) return;
    const answer = event.data.answers.map(item => item.answer).join('\n')
      || (event.data.outcome === 'skipped' ? 'Skipped' : '');
    if (!answer) return;
    recordBotTaskChoice(services, services === botServices, { ...caller, task: caller.task }, requestId, answer);
  }
}

/** Permission responses use the durable turn + request identity, before its handle is cleared. */
export function recordBotPermissionAnswer(
  source: { nodeId: string; ownerUserId?: string | null },
  input: { turnId?: string; requestId: number; allowed: boolean; text: string },
  services: BotServices = botServices,
): void {
  if (!source.ownerUserId && services === botServices) {
    const node = botNodeOwner(source.nodeId);
    if (!node) return;
    source = { ...source, ownerUserId: node.ownerUserId ?? LOCAL_AGENT_OWNER_ID };
  }
  const caller = resolveBotCaller(source, services);
  if (caller?.role !== 'task' || !caller.task) return;
  const turnId = input.turnId ?? caller.turnId;
  if (!turnId) return;
  services.ledger.append(caller.ownerUserId, {
    botId: caller.botId, workspaceId: caller.workspaceId, task: caller.task, nodeId: caller.nodeId,
    kind: input.allowed ? 'approved' : 'denied', text: input.text,
    requestId: `${turnId}:${input.requestId}`, eventKey: `permission:${turnId}:${input.requestId}`,
  });
}
