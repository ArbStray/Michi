/**
 * Questions for the user from a Claude session: the ask_user tool, Claude's
 * own AskUserQuestion (claudeToolGate.ts) and MCP elicitation, all on the
 * user-input card. They wait with no time limit: answered, skipped, or ended
 * with the turn or the call.
 */
import type { ElicitationRequest, ElicitationResult } from '@anthropic-ai/claude-agent-sdk';
import type { FormField, UserInputAnswer } from '../../contract/events';
import { askUserAnswers } from '../../mcp-host/askUser';
import type { AskUserAnswers } from '../../mcp-host/types';
import { formElicitationContent, formElicitationFields } from '../../core/formElicitation';
import { nextInteractionRequestId } from '../../core/pendingInteractions';
import { ownerMode } from '../../contract/host';
import { MICHI_INTERNAL_MCP_NAME } from './claudeMcpConfig';
import type { ClaudeSessionCore } from './claudeSessionCore';

type InputCore = Pick<ClaudeSessionCore, 'host' | 'owner' | 'toolProfile' | 'permissionBroker' | 'turnAbort' | 'queue' | 'pendingUserInputs'
  | 'ensureSelfTurnController' | 'skipUserInput' | 'isQuickAnswerTurn'>;

/** The questions of one user-input card, as ask_user and MCP elicitation build them. */
export type AskUserQuestions = Array<{
  question: string;
  header?: string;
  options: Array<{ label: string; description?: string }>;
  multiSelect: boolean;
  field?: FormField;
}>;

export function makeOnAskUser(s: InputCore) {
  return async (questions: AskUserQuestions, signal?: AbortSignal): Promise<AskUserAnswers | null> => {
    const answers = await askUserRaw(s, questions, signal);
    return answers ? askUserAnswers(questions, answers) : null;
  };
}

/** Put questions on the user-input card; null when unanswered, skipped or cancelled. */
async function askUserRaw(s: InputCore, questions: AskUserQuestions, signal?: AbortSignal): Promise<UserInputAnswer[] | null> {
  if (s.isQuickAnswerTurn?.()) return null;
  if (signal?.aborted || s.turnAbort?.signal.aborted) return null;
  const questionTurn = s.ensureSelfTurnController();
  const queue = s.queue;
  const requestId = nextInteractionRequestId();

  const abort = () => s.skipUserInput(requestId);
  signal?.addEventListener('abort', abort, { once: true });
  const answers = await new Promise<UserInputAnswer[] | null>((resolve) => {
    s.pendingUserInputs.set(requestId, { resolve });
    queue.push({ kind: 'user_input_request', requestId, questions });
  }).finally(() => signal?.removeEventListener('abort', abort));

  if (answers && !signal?.aborted && !questionTurn?.signal.aborted && s.turnAbort === questionTurn && s.queue === queue) {
    queue.push({ kind: 'user_input_resolved', requestId, answers });
    return answers;
  }

  queue.push({ kind: 'user_input_resolved', requestId, answers: [] });
  return null;
}

/**
 * A typed form from one of the user's MCP servers, in a chat, is asked on
 * the user-input card under the server's name. URL flows, untyped forms,
 * Michi's own server, Runs and restricted profiles are declined. This is
 * not a permission: nothing is granted or kept.
 */
export async function elicit(s: InputCore, req: ElicitationRequest, signal: AbortSignal): Promise<ElicitationResult> {
  if (s.isQuickAnswerTurn?.()) return { action: 'decline' };
  if (ownerMode(s.owner) !== 'interactive' || s.permissionBroker || s.host.profile.isRestricted(s.toolProfile)
    || req.serverName === MICHI_INTERNAL_MCP_NAME || req.mode === 'url') return { action: 'decline' };
  const fields = formElicitationFields({ message: req.message, requestedSchema: req.requestedSchema });
  if (!fields.length) return { action: 'decline' };
  if (signal.aborted || s.turnAbort?.signal.aborted) return { action: 'cancel' };
  const answers = await askUserRaw(s, fields.map((field) => ({ ...field.question, header: req.serverName })), signal);
  return answers ? { action: 'accept', content: formElicitationContent(fields, answers) as Extract<ElicitationResult, { action: 'accept' }>['content'] } : { action: 'cancel' };
}
