import type { AcpHandlerContext, AcpIncomingRequest, AcpUpdate } from './types';
import { formElicitationContent, formElicitationFields } from '../../core/formElicitation';

/** Elicitation IDs stay apart from the host's own ask_user IDs. */
export const ELICITATION_REQUEST_ID_BASE = 1_000_000_000;

/** ACP's prompt-result usage names, by the usage_summary field each fills. */
const PROMPT_USAGE_FIELDS = {
    inputTokens: 'inputTokens',
    outputTokens: 'outputTokens',
    cachedInputTokens: 'cachedReadTokens',
    reasoningOutputTokens: 'thoughtTokens',
    totalTokens: 'totalTokens',
} as const;

export function promptTokenUsage(usage: unknown): AcpUpdate | undefined {
    if (!usage || typeof usage !== 'object') return undefined;
    const tokens: Record<string, number> = {};
    for (const [field, name] of Object.entries(PROMPT_USAGE_FIELDS)) {
        const value = (usage as Record<string, unknown>)[name];
        if (typeof value === 'number' && Number.isFinite(value)) tokens[field] = value;
    }
    return Object.keys(tokens).length ? { sessionUpdate: 'usage_summary', source: 'acp', ...tokens } : undefined;
}

/**
 * ACP `elicitation/create` in form mode, shown as
 * Michi's user-input card, answered `accept` with the chosen values (typed
 * text in `<key>_other` when the form has one), or `cancel` when the user
 * skips it, the turn ends, or nothing can show it.
 */
export async function answerElicitation(msg: AcpIncomingRequest, ctx: AcpHandlerContext): Promise<void> {
    const params = msg.params ?? {};
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId : undefined;
    const fields = params.mode === undefined || params.mode === 'form' ? formElicitationFields(params) : [];
    if (!sessionId || !ctx.hasSession(sessionId) || fields.length === 0) {
        ctx.reply(msg.id, { action: 'cancel' });
        return;
    }
    const requestId = ELICITATION_REQUEST_ID_BASE + ctx.nextUserInputRequestId();
    ctx.pushUpdate(sessionId, { sessionUpdate: 'user_input_request', requestId, questions: fields.map((field) => field.question) });
    const answers = await ctx.waitForUserInput(requestId, sessionId);
    ctx.pushUpdate(sessionId, { sessionUpdate: 'user_input_resolved', requestId, answers: answers ?? [] });
    ctx.reply(msg.id, answers ? { action: 'accept', content: formElicitationContent(fields, answers) } : { action: 'cancel' });
}
