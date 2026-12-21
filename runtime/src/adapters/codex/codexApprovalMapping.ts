// How CodexSession maps Codex's approval and user-input server requests onto
// Michi's events and back onto Codex's responses. Pure; the session keeps the
// pending requests, their timers and the decision of which path a request takes.
import type { RuntimePermissionDecision } from '../../contract/types';
import type { PermissionOption, UserInputQuestion } from '../../contract/events';
import { permissionRequestEvent, type PermissionRequestEvent } from '../../core/approvals';
import { firstString, permissionDetailLine } from '../../core/permissionPrompt';

/**
 * Codex's canonical permission tool name for an approval method, used for
 * display, chat grants and the Run permission broker. Command and file
 * approvals are the only methods routed here; they map onto bash and edit.
 */
export function canonicalToolNameFromMethod(method: string): string {
  if (method === 'item/commandExecution/requestApproval') return 'bash';
  if (method === 'item/fileChange/requestApproval') return 'edit';
  // Unknown methods — use the last segment
  const parts = method.split('/');
  return parts[parts.length - 1] ?? method;
}

/**
 * The canonical form under which one chat approval covers another request
 * (ApprovalCoordinator.covers). The names canonicalToolNameFromMethod gives
 * the routed approvals, bash and edit, are already the host's grant keys.
 */
export function codexGrantToolName(toolName: string): string {
  return toolName;
}

/** What a Codex approval's card says besides the call itself. */
export interface CodexPermissionContext {
  /** A sandbox escalation (a Run broker's ask): the card says so, with the working directory and Codex's reason. */
  access?: 'outside_sandbox';
  /** Why Michi asks (a forced ask). */
  reason?: string;
  /** The sub-agent thread that asks, by codexChildName. */
  subagent?: string;
}

/** Codex's envelope around an approval's call. The call is the tool's input only,
 * as a tool_call's inputJson is (core/toolCallEvents.ts), so one command reads the
 * same on every runtime. */
const CODEX_APPROVAL_ENVELOPE = new Set(['threadId', 'turnId', 'itemId', 'startedAtMs']);

function codexCallInput(params: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(params).filter(([key]) => !CODEX_APPROVAL_ENVELOPE.has(key)));
}

/**
 * The permission request a Codex approval shows the user. `toolName` is
 * canonical (canonicalToolNameFromMethod, or a Michi host tool's name).
 * Codex names the gated call by `itemId`, the item id its item/started
 * carries, which codexEventTranslator makes the tool_call's toolCallId.
 */
export function codexPermissionRequest(
  requestId: number,
  params: Record<string, unknown>,
  toolName: string,
  options: PermissionOption[],
  context: CodexPermissionContext = {},
): PermissionRequestEvent {
  const outside = context.access === 'outside_sandbox';
  const itemId = firstString(params, ['itemId']);
  const reason = [outside ? 'Access: outside the Codex sandbox for this operation' : undefined, context.reason].filter(Boolean).join('\n\n');
  return permissionRequestEvent({
    requestId,
    ...(itemId ? { toolCallId: itemId } : {}),
    toolName,
    input: codexCallInput(params),
    options,
    source: 'codex_approval',
    ...(reason ? { reason } : {}),
    ...(outside ? { notes: [
      permissionDetailLine('Working directory', firstString(params, ['cwd']), 320),
      permissionDetailLine('Reason', firstString(params, ['reason']), 240),
    ] } : {}),
    ...(context.subagent !== undefined ? { subagent: { name: context.subagent } } : {}),
  });
}

/** The options an Agent Run's broker "ask" offers: no grant is ever persisted. */
export function codexRunAskOptions(): PermissionOption[] {
  return [
    { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' },
  ];
}

/**
 * Codex's decision for an Agent Run broker decision, or null when the broker
 * says "ask" (or anything else) and the user is asked instead.
 */
export function codexBrokerDecision(decision: RuntimePermissionDecision): 'accept' | 'acceptForSession' | 'decline' | null {
  switch (decision) {
    case 'allow_once':
      return 'accept';
    case 'allow_always':
      // Attempt-scoped allow → acceptForSession; no grant is persisted.
      return 'acceptForSession';
    case 'deny':
      return 'decline';
    case 'ask':
    default:
      return null;
  }
}

/** The questions of a `requestUserInput` request, or null when it must be answered with no answers. */
export function codexUserInputQuestions(params: Record<string, unknown>): UserInputQuestion[] | null {
  const questions: Record<string, unknown>[] = Array.isArray(params.questions) ? params.questions : [];
  // The generic question UI persists answers and is not a secret-input surface.
  // Do not downgrade a secret prompt to a normal text field.
  if (questions.some((q) => !q || typeof q.id !== 'string' || q.isSecret === true)
    || new Set(questions.map((q) => q.id)).size !== questions.length) {
    return null;
  }
  return questions.map((q: Record<string, unknown>) => ({
    id: q.id as string,
    question: String(q.question ?? ''),
    header: typeof q.header === 'string' ? q.header : undefined,
    options: Array.isArray(q.options)
      ? (q.options as Array<Record<string, unknown>>).map((o) => ({
          label: String(o.label ?? ''),
          description: typeof o.description === 'string' ? o.description : undefined,
        }))
      : [],
    multiSelect: false,
  }));
}
