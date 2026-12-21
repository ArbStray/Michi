import { calledShowToUser, isCollaborationInput, isPersonChatMessage, isShowToUserToolTitle } from 'michi-shared';
import type { ChatMessage } from '../../state/chatTypes';

/**
 * Turns another thread started fold into one line; what the agent sent the
 * user with show_to_user stays outside it, as a reply.
 *
 * Which turns are collaboration turns is shared with the backend (shared
 * collaborationTurn: a thread message or reply; never a plan step, a
 * Companion send or a scheduled job's run, which the user reads as it is).
 * A turn runs to the next user message that starts a turn of its own: Michi's
 * automatic continuations and the messages steered into it stay in it. An
 * Agent Run wake starts its own turn, shown as it is, as the backend reads it
 * (services/collaborationTurn.ts turnViewOf): the Runs may belong to the
 * person's task, and that turn's agent answers the user directly because
 * show_to_user refuses it. Consecutive collaboration turns share
 * one fold; a turn that told the user something ends its fold and the told
 * text follows it, so the transcript keeps its order. A turn with a card
 * (an approval, a question, a form) is never folded: it waits on the user.
 * Nor is the turn Michi wrote to hold an Agent Run another machine asked for
 * (cross-machine P2): the user here allowed the Run, and it shows under it.
 * Nor is a turn started by a message the pane's header shows (a Bot task's
 * goal, transcriptHeaderMessage.ts): it is the conversation's own work.
 */

export interface CollabFold {
  /** First message index in the fold. */
  start: number;
  /** One past the last message index in the fold. */
  end: number;
  /** The thread that started each turn, in order, by title. */
  sources: string[];
  /** The fold holds the turn still streaming. */
  live: boolean;
  /** What the fold's last turn sent the user, in call order. */
  told: Array<{ messageIndex: number; text: string }>;
}

function toldTexts(m: ChatMessage): string[] {
  if (m.role !== 'assistant') return [];
  return m.toolCalls.flatMap((tool) => {
    // A refused call showed nothing (shared calledShowToUser).
    if (!isShowToUserToolTitle(tool.title) || !tool.inputJson || !calledShowToUser([tool])) return [];
    try {
      const text = (JSON.parse(tool.inputJson) as { text?: unknown }).text;
      return typeof text === 'string' && text.trim() ? [text.trim()] : [];
    } catch {
      return [];
    }
  });
}

/** A message the person steered into a running turn (a relayed thread message is not theirs). */
const personSteer = (m: ChatMessage) => m.role === 'user' && !!m.steered && isPersonChatMessage(m);

/** Approvals, questions and drawn cards wait on the user: their turn stays in view. */
const hasCard = (m: ChatMessage) => m.role === 'assistant' && !!m.blocks?.some((b) => b.kind === 'user-input' || b.kind === 'blocks');

/** The user message of a turn that holds another machine's Agent Run (shared ThreadMessageSource.about). */
const holdsPeerRun = (m: ChatMessage) => !!m.threadMessage?.about && m.threadMessage.kind !== 'reply';

/**
 * Folds keyed by their first index. `streaming`: the thread's tail turn is
 * running. `inHeader`: the messages the pane's header shows.
 */
export function planCollabFolds(
  messages: readonly ChatMessage[], streaming: boolean, inHeader?: ((message: ChatMessage) => boolean) | null,
): Map<number, CollabFold> {
  const folds = new Map<number, CollabFold>();
  let open: CollabFold | null = null;
  const close = () => { if (open) folds.set(open.start, open); open = null; };
  let i = 0;
  while (i < messages.length) {
    const m = messages[i];
    if (m.role !== 'user' || !isCollaborationInput(m)) { close(); i += 1; continue; }
    // A turn runs past Michi's continuations and the messages steered into it; an Agent Run wake starts its own,
    // and so does a turn the runtime began itself (a subagent's wake): it has no user message, only an answer
    // right after the last one (backend turnViewOf shows it as it is).
    let end = i + 1;
    while (end < messages.length) {
      const next = messages[end];
      if (next.role === 'user' ? !next.autoContinue && !next.steered : messages[end - 1].role === 'assistant') break;
      end += 1;
    }
    // A person who steered into it reads its answer; a card waits on them.
    const turn = messages.slice(i + 1, end);
    if (holdsPeerRun(m) || inHeader?.(m) || turn.some((t) => hasCard(t) || personSteer(t))) { close(); i = end; continue; }
    const fold: CollabFold = open ?? { start: i, end, sources: [], live: false, told: [] };
    fold.end = end;
    // A thread on another machine says where it is: "Soak test r4 on devbox".
    const from = m.threadMessage?.fromTitle ?? 'another thread';
    fold.sources.push(m.threadMessage?.fromMachine ? `${from} on ${m.threadMessage.fromMachine}` : from);
    fold.live = streaming && end === messages.length;
    for (let k = i + 1; k < end; k++) {
      for (const text of toldTexts(messages[k])) fold.told.push({ messageIndex: k, text });
    }
    open = fold;
    // Told the user something: the fold ends here and the text follows it.
    if (fold.told.length > 0 && !fold.live) close();
    i = end;
  }
  close();
  return folds;
}

/** The fold's line: who it was with, how many turns, and what runs now. */
export function collabFoldWords(fold: CollabFold): { lead: string; rest: string } {
  const n = fold.sources.length;
  const names = [...new Set(fold.sources)];
  if (fold.live) return { lead: `Replying to ${fold.sources[n - 1]}…`, rest: n > 1 ? `${n - 1} earlier` : '' };
  return { lead: `Talked with ${names.join(', ')}`, rest: `${n} ${n === 1 ? 'message' : 'messages'}` };
}
