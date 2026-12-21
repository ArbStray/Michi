import { isPersonChatMessage } from 'michi-shared';
import type { ChatMessage } from '../../state/chatTypes';
import type { TurnUsageInfo } from './MessageBlock';
import type { SteerLayout } from './steerPlacement';

/** Self-turn input ids also identify Michi's messages from before source metadata was recorded. */
export function isPersonTranscriptMessage(message: ChatMessage): boolean {
  return message.role === 'user' && !message.id.startsWith('u-self-') && isPersonChatMessage(message);
}

/** A finished reply with nothing to show: no answer, thought, plan, tool call or block. */
export function isEmptyReply(m: ChatMessage): boolean {
  return !m.text.trim() && !m.thought && !m.plan?.length && m.toolCalls.length === 0 && !m.blocks?.length;
}

/**
 * A message Michi sent the agent to carry a reply on, which the transcript
 * leaves out: an Agent Run wake's prompt (the Run's line in the reply that
 * started it already shows its end or its question), or a continuation after
 * a throttle, a usage reset, a sign-in or a restart (backend
 * services/autoContinue.ts; the failed line said it would come). The reply it
 * started reads as the next part of the reply before it (messageRunPositions).
 */
export function isCarryOnInput(message: ChatMessage): boolean {
  return message.role === 'user' && (!!message.agentRunWake || !!message.autoContinue);
}

/**
 * A reply part Michi carried on that wrote nothing, such as a throttled try:
 * no row, as the next part or the failed line under it tells what happened.
 * The run's last part, which holds the meta line or the failed line, and a
 * part still streaming always keep theirs.
 */
export function isEmptyCarriedPart(message: ChatMessage, position: MessageRunPosition | undefined): boolean {
  return message.role === 'assistant' && !!position?.runContinues && !message.streaming
    && isEmptyReply(message) && !message.subagents?.length;
}

/**
 * The transcript's list draws no row for Michi's carry-on prompts, for a
 * reply part they carried on that wrote nothing, or for a steered message
 * its reply shows inside (steerLayout). A view put on a message goes to a
 * row the list draws.
 */
export function isLeftOutOfList(message: ChatMessage, steers: SteerLayout, position: MessageRunPosition | undefined): boolean {
  return steers.inline.has(message.id) || isCarryOnInput(message) || isEmptyCarriedPart(message, position);
}

/**
 * How many throttled tries Michi made in the run of replies that ends at
 * `end` (its continuations after a 429, 529 or overload): the run's meta line
 * counts them once an answer came through.
 */
export function throttledRetriesIn(messages: readonly ChatMessage[], start: number, end: number): number {
  let count = 0;
  for (let k = start; k <= end; k++) if (messages[k]?.autoContinue?.reason === 'throttled') count += 1;
  return count;
}

/**
 * Where a message sits in a run of replies. Replies with no user message
 * between them (a turn woken by a finished subagent or a thread message)
 * read as one message: the agent label shows on the first part only, and the
 * actions and usage on the last. A carry-on prompt between them is not
 * shown, so it does not end the run either.
 */
export interface MessageRunPosition {
  /** A reply directly before this one belongs to the same run. */
  continuesRun: boolean;
  /** A reply directly after this one belongs to the same run. */
  runContinues: boolean;
  /** Index of the run's first part (the message itself outside a run). */
  start: number;
}

/**
 * Run positions of `messages`. `breakBefore` is the index a divider renders
 * before (the inherited-history boundary); runs do not cross it.
 */
export function messageRunPositions(messages: readonly ChatMessage[], breakBefore?: number): MessageRunPosition[] {
  const joins = (i: number) => {
    if (messages[i].role !== 'assistant') return false;
    let previous = i - 1;
    while (previous >= 0 && isCarryOnInput(messages[previous])) previous -= 1;
    const crossesBreak = breakBefore !== undefined && breakBefore > previous && breakBefore <= i;
    return previous >= 0 && !crossesBreak && messages[previous].role === 'assistant';
  };
  const positions: MessageRunPosition[] = [];
  let start = 0;
  for (let i = 0; i < messages.length; i++) {
    const continuesRun = joins(i);
    if (!continuesRun && !isCarryOnInput(messages[i])) start = i;
    let next = i + 1;
    while (next < messages.length && isCarryOnInput(messages[next])) next += 1;
    positions.push({ continuesRun, runContinues: next < messages.length && joins(next), start });
  }
  return positions;
}

function sumAll(parts: readonly TurnUsageInfo[], pick: (u: TurnUsageInfo) => number | undefined): number | undefined {
  let total = 0;
  for (const part of parts) {
    const value = pick(part);
    if (value === undefined) return undefined;
    total += value;
  }
  return total;
}

/**
 * One usage line for a whole run, over the parts that report usage (older
 * replies may have none, and showed no line either). Durations add up over
 * the parts that have one; a count shows only when every such part reports
 * it. The context share is the last part's.
 */
export function mergeRunUsage(parts: readonly (TurnUsageInfo | undefined)[]): TurnUsageInfo | undefined {
  const known = parts.filter((u): u is TurnUsageInfo => !!u);
  if (known.length === 0) return undefined;
  if (known.length === 1) return known[0];
  const durations = known.filter((u) => u.durationMs !== undefined);
  const durationMs = durations.length > 0 ? durations.reduce((sum, u) => sum + u.durationMs!, 0) : undefined;
  if (known.some((u) => u.unverifiable)) {
    return { durationMs, unverifiable: true };
  }
  const charges = known.map((u) => u.charge);
  const first = charges[0];
  const charge = first && charges.every((c) => c && c.unit === first.unit)
    ? {
        amount: charges.reduce((sum, c) => sum + c!.amount, 0),
        unit: first.unit,
        provenance: charges.every((c) => c!.provenance === first.provenance) ? first.provenance : 'unknown' as const,
      }
    : undefined;
  return {
    durationMs,
    charge,
    credits: charge ? undefined : sumAll(known, (u) => u.credits),
    totalTokens: sumAll(known, (u) => u.totalTokens),
    inputTokens: sumAll(known, (u) => u.inputTokens),
    cachedInputTokens: sumAll(known, (u) => u.cachedInputTokens),
    outputTokens: sumAll(known, (u) => u.outputTokens),
    reasoningOutputTokens: sumAll(known, (u) => u.reasoningOutputTokens),
    contextUsagePercentage: known[known.length - 1].contextUsagePercentage,
  };
}
