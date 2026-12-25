/**
 * What ChatHub sends with a turn beside its text: the host blocks (Michi
 * Memory, workspace instructions, the delegation policy) and, beside the
 * turn, a sidecar title.
 */
import { CHAT_STREAM_EVENTS, threadMessageBody } from "michi-shared";
import { log as appLog } from "../services/logger";
import { SCHEDULED_SUBAGENTS_OFF_CONTEXT, scheduledTurnAgentRunsForMessage } from '../services/scheduledJobs/agentRuns';
import { descriptorOf } from "michi-runtime/internal/core/descriptors";
import { getRuntime } from "./registry";
import { isRunOwner } from './ownerMapping';
import type { AgentSession } from "./types";
import type { MemoryInjector, PreparedMemoryContext } from './memoryInjection';
import type { InstructionsInjector, PreparedInstructionsContext } from './instructionsInjection';
import type { DelegationInjector, PreparedDelegationContext } from './delegationInjection';
import type { SidecarTitleGenerator, StartTurnArgs } from './chatHubTypes';
import type { ChatHubCore } from './chatHubCore';
import { append, logInfo, type TurnLog } from './chatTurnLog';

export const runtimeSidecarTitleGenerator: SidecarTitleGenerator = async ({ session, userText, contextText, ownerUserId }) => {
  const runtime = getRuntime(session.runtimeId);
  if (!runtime?.generateTitle) return null;
  return runtime.generateTitle({ userText, contextText, ownerUserId, sessionId: session.id });
};

/** The user's message as shown and the text it quotes, for titles; none for an empty message. */
export function titleSourceOf(args: StartTurnArgs): { text: string; context?: string } | undefined {
  const text = (args.displayText ?? args.text).trim();
  if (!text) return undefined;
  const context = args.userMetadata?.quotedText?.trim();
  return context ? { text, context } : { text };
}

/** A host block a turn carries (Michi Memory, workspace instructions, the delegation policy): the session holds it once the turn completes. */
export type InjectedTurnContext = Pick<PreparedMemoryContext | PreparedInstructionsContext | PreparedDelegationContext, 'delivered'>;

export function injectedContexts(...contexts: Array<InjectedTurnContext | null>): InjectedTurnContext[] {
  return contexts.filter((context): context is InjectedTurnContext => context !== null);
}

/** The workspace instructions and the delegation policy a turn carries, as one instructionsContext. */
export function instructionsContext(instructions: PreparedInstructionsContext | null, delegation: PreparedDelegationContext | null,
  bot?: { text: string } | null): string | undefined {
  return [instructions?.text, delegation?.text, bot?.text].filter(Boolean).join('\n\n') || undefined;
}

/**
 * A turn that starts with "/" may be a command the runtime runs only when
 * it leads the prompt (and that may reset its context), so it carries no
 * host block and the next turn sends them again. A skill turn's text is
 * what followed the skill's name, never a runtime command.
 */
function leadsWithRuntimeCommand(log: TurnLog): boolean {
  return !log.skill && log.wireText.trimStart().startsWith('/');
}

/** The Michi Memory block for a turn about to be sent, or null. */
export function prepareMemory(
  memoryInjector: Pick<MemoryInjector, 'prepare' | 'forget'> | null, session: AgentSession, log: TurnLog,
): PreparedMemoryContext | null {
  if (!memoryInjector) return null;
  if (leadsWithRuntimeCommand(log)) {
    memoryInjector.forget(session);
    return null;
  }
  const visible = log.snapshot.userMessage?.content ?? '';
  return memoryInjector.prepare({
    session,
    ownerUserId: log.ownerUserId,
    workspaceId: log.snapshot.workspaceId,
    nodeId: log.nodeId,
    turnId: log.turnId,
    // What selects related notes: the user's words, a scheduled job's prompt or a delivered
    // message's body (without its thread-message framing); never the wire text, which can
    // carry context prefixes and mention expansions.
    query: log.humanOrigin ? visible : threadMessageBody(visible),
    scheduledJob: !!log.snapshot.userMessage?.metadata?.scheduledJobId,
  });
}

/**
 * What a turn about to be sent carries of the workspace instructions
 * (agents/instructionsInjection), or null: the instructions when the
 * session does not hold the current ones.
 */
export function prepareInstructions(
  instructionsInjector: Pick<InstructionsInjector, 'prepare' | 'forget'> | null, session: AgentSession, log: TurnLog,
): PreparedInstructionsContext | null {
  if (!instructionsInjector) return null;
  if (leadsWithRuntimeCommand(log)) {
    instructionsInjector.forget(session);
    return null;
  }
  return instructionsInjector.prepare({
    session, workspaceId: log.snapshot.workspaceId, nodeId: log.nodeId, turnId: log.turnId,
  });
}

/**
 * What a turn about to be sent carries of the chat's delegation policy
 * (agents/delegationInjection), or null. A scheduled job's turn whose
 * subagents are refused (services/scheduledJobs/agentRuns.ts) carries a
 * line saying so instead, for that turn only: the session keeps what it
 * holds of the policy for the user's own turns.
 */
export function prepareDelegation(
  delegationInjector: Pick<DelegationInjector, 'prepare' | 'forget'> | null, session: AgentSession, log: TurnLog,
): PreparedDelegationContext | null {
  if (!delegationInjector) return null;
  if (leadsWithRuntimeCommand(log)) {
    delegationInjector.forget(session);
    return null;
  }
  if (scheduledTurnAgentRunsForMessage(log.nodeId, log.snapshot.userMessage?.metadata)?.decision === 'refuse') {
    return { text: SCHEDULED_SUBAGENTS_OFF_CONTEXT, delivered: () => {} };
  }
  return delegationInjector.prepare({ session, ownerUserId: log.ownerUserId, nodeId: log.nodeId });
}

/**
 * Kick off sidecar title generation for an untitled chat node. Runs beside
 * the main turn and never awaits it: whichever title arrives first wins
 * because both the durable projection (`setTitleIfEmpty`) and the renderer
 * lock the first non-blank title. A result that lands after the turn ended
 * is dropped — the agent's sentinel or the stored first sentence covers it.
 */
export function maybeGenerateTitle(
  hub: Pick<ChatHubCore, 'titleGenerator' | 'nodeTitle' | 'turns' | 'backgroundSubscribers' | 'subscribers'>,
  args: StartTurnArgs,
  log: TurnLog,
): void {
  if (log.quickAnswer) return;
  const runtime = getRuntime(args.session.runtimeId);
  if (runtime && descriptorOf(runtime).topology.hostTitleRequiresOptIn === true && args.enableKiroSidecarTitle !== true) return;
  const generator = hub.titleGenerator;
  if (!generator) return;
  if (isRunOwner(args.session.owner)) return;
  const source = titleSourceOf(args);
  if (!source) return;
  const { text: userText, context: contextText } = source;
  let existing: string | null;
  try {
    existing = hub.nodeTitle(log.nodeId);
  } catch {
    return;
  }
  if (existing && existing.trim().length > 0) return;

  const startedAt = Date.now();
  let pending: Promise<string | null>;
  try {
    pending = Promise.resolve(generator({ session: args.session, nodeId: log.nodeId, userText, contextText, ownerUserId: log.ownerUserId }));
  } catch (err) {
    pending = Promise.reject(err);
  }
  void pending.then((title) => {
    const trimmed = title?.trim() ?? '';
    if (!trimmed) return;
    if (hub.turns.get(args.chatId) !== log || log.status !== 'active') {
      logInfo('sidecar title arrived after turn ended; dropped', log, {
        durationMs: Date.now() - startedAt,
        runtimeId: args.session.runtimeId,
      });
      return;
    }
    if (log.snapshot.nodeMetadata.title) return;
    append(hub, args.chatId, log, {
      event: CHAT_STREAM_EVENTS.title,
      data: { title: trimmed },
    });
    logInfo('sidecar title applied', log, {
      durationMs: Date.now() - startedAt,
      runtimeId: args.session.runtimeId,
      titleChars: trimmed.length,
    });
  }, (err: unknown) => {
    appLog.warn('chat', 'sidecar title generation failed', {
      turnId: log.turnId,
      nodeId: log.nodeId,
      runtimeId: args.session.runtimeId,
      error: err instanceof Error ? err.message : String(err),
    });
  });
}
