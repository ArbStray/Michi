import { permissionInteractionId, type BotApprovalAnswerPort } from './approvals';
import { chatHub } from '../../agents/chatHub';
import { getSessionForUser } from '../../agents/sessionRegistry';
import { answerSessionPermission } from '../chatPermissionAnswers';

/** Answers a reviewed approval on the chat hub's live card, beside answerSessionPermission. */
export const botApprovalAnswers: BotApprovalAnswerPort = {
  pending(item) {
    const pending = item.channel === 'permission'
      ? chatHub.getPendingPermission(item.nodeId) : chatHub.getPendingUserInput(item.nodeId);
    if (!pending?.turnId || pending.requestId !== item.requestId || pending.turnId !== item.turnId
      || chatHub.activeTurnIdForNode(item.nodeId) !== item.turnId) return false;
    return item.channel === 'permission'
      ? (pending.interactionId ?? permissionInteractionId(pending.turnId, pending.requestId)) === item.id
      : pending.interactionId === item.id;
  },
  answer(item, optionId) {
    const session = getSessionForUser(item.nodeId, item.owner);
    if (!session || !this.pending(item)) return { ok: false, error: 'The original turn is no longer waiting.' };
    if (item.channel === 'permission') return answerSessionPermission(session,
      optionId === null ? { requestId: item.requestId, cancel: true } : { requestId: item.requestId, optionId },
      chatHub, { turnId: item.turnId, interactionId: item.id });
    if (optionId === null) return { ok: false, error: 'The host card has no declining choice.' };
    if (!session.respondToUserInput || !item.action.questions) return { ok: false, error: 'The session cannot answer this card.' };
    const answers = item.action.questions.map(question => ({ question: question.question, answer: optionId }));
    session.respondToUserInput(item.requestId, answers);
    chatHub.resolveUserInput(item.nodeId, item.requestId, answers, false);
    return { ok: true };
  },
};
