import { isPersonChatMessage, type BlockAnswerSource, type MichiPageBlock } from 'michi-shared';
import type { ChatMessage, ChatNodeState } from '../../../state/chatTypes';

/**
 * What came after one reply that showed blocks (show_blocks), read from the
 * thread's durable transcript order at render time, so it is the same after
 * a reload. It needs no storage of its own.
 */
export interface ReplyFollowUps {
  /**
   * Messages the person wrote after the reply (isPersonChatMessage), an
   * answer from one of its cards included. One ends the wait of every card
   * of the reply still unanswered: the person answered in the chat. A user
   * message Michi sent (an automatic continuation, a follow-up, another
   * thread's message or reply, a scheduled run's input) is not counted. The
   * backend's Waiting on you reads the same rule (pages/chatBlockWait.ts).
   */
  usersAfter: number;
  /** The first of those messages, which a card answered in the chat links to. */
  firstAfterId?: string;
  /** Its blocks whose answer waits in the composer queue. */
  queued: ReadonlySet<string>;
  /** Its blocks whose answer is a message in the transcript, which shows it. */
  answered: ReadonlySet<string>;
}

export interface ChatBlockFollowUps {
  /** By the id of each assistant message that showed blocks. */
  replies: ReadonlyMap<string, ReplyFollowUps>;
  /** The block each answering message answers, by the message's id, so the message can say what was answered. */
  answers: ReadonlyMap<string, MichiPageBlock>;
  /** The thread is answering: an answer sent now waits in its queue. */
  streaming: boolean;
}

const NO_IDS: ReadonlySet<string> = new Set();
export const NO_FOLLOW_UPS: ChatBlockFollowUps = { replies: new Map(), answers: new Map(), streaming: false };

/** The block of `m` (a reply) an answer names. */
function shownBlock(m: ChatMessage, blockId: string): MichiPageBlock | undefined {
  for (const shown of m.blocks ?? []) {
    if (shown.kind !== 'blocks') continue;
    const block = shown.blocks.find((each) => !!each && typeof each === 'object' && (each as { id?: unknown }).id === blockId);
    if (block) return block as MichiPageBlock;
  }
  return undefined;
}

const showsBlocks = (m: ChatMessage) => m.role === 'assistant' && !!m.blocks?.some((block) => block.kind === 'blocks');

/**
 * Every reply's follow-ups in one pass from the end of the transcript. Reads
 * only what streamed chunks leave alone (message roles and ids, who sent a
 * user message, whether a reply shows blocks, the queue and the status), so
 * TPane keeps it on the structural channel.
 */
export function chatBlockFollowUps(node: ChatNodeState | undefined): ChatBlockFollowUps {
  if (!node) return NO_FOLLOW_UPS;
  const replies = new Map<string, ReplyFollowUps>();
  const answers = new Map<string, MichiPageBlock>();
  /** The answering messages met so far, waiting for the reply each names: it comes before them. */
  const waiting = new Map<string, Array<{ id: string; source: BlockAnswerSource }>>();
  let usersAfter = 0;
  let firstAfterId: string | undefined;
  for (let i = node.messages.length - 1; i >= 0; i--) {
    const m = node.messages[i];
    if (m.role === 'user') {
      if (isPersonChatMessage(m)) { usersAfter += 1; firstAfterId = m.id; }
      if (m.blockAnswer) waiting.set(m.blockAnswer.messageId, [...waiting.get(m.blockAnswer.messageId) ?? [], { id: m.id, source: m.blockAnswer }]);
    } else if (showsBlocks(m)) {
      const named = waiting.get(m.id) ?? [];
      for (const { id, source } of named) {
        const block = shownBlock(m, source.blockId);
        if (block) answers.set(id, block);
      }
      replies.set(m.id, { usersAfter, ...(firstAfterId ? { firstAfterId } : {}), queued: NO_IDS,
        answered: named.length ? new Set(named.map(({ source }) => source.blockId)) : NO_IDS });
    }
  }
  for (const entry of node.pendingQueued ?? []) {
    const reply = entry.blockAnswer && replies.get(entry.blockAnswer.messageId);
    if (!reply || !entry.blockAnswer) continue;
    replies.set(entry.blockAnswer.messageId, { ...reply, queued: new Set([...reply.queued, entry.blockAnswer.blockId]) });
  }
  return replies.size === 0 && node.status !== 'streaming' ? NO_FOLLOW_UPS : { replies, answers, streaming: node.status === 'streaming' };
}

const sameIds = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((id) => b.has(id));

export function sameChatBlockFollowUps(a: ChatBlockFollowUps, b: ChatBlockFollowUps): boolean {
  if (a === b) return true;
  if (a.streaming !== b.streaming || a.replies.size !== b.replies.size) return false;
  if (a.answers.size !== b.answers.size) return false;
  for (const [id, block] of a.answers) if (b.answers.get(id) !== block) return false;
  for (const [id, x] of a.replies) {
    const y = b.replies.get(id);
    if (!y || x.usersAfter !== y.usersAfter || x.firstAfterId !== y.firstAfterId || !sameIds(x.queued, y.queued) || !sameIds(x.answered, y.answered)) return false;
  }
  return true;
}

/**
 * The person went on in the chat after this reply: a message they wrote
 * follows it, so its cards that have no answer stored are answered there.
 */
export function answeredInChat(reply: ReplyFollowUps | undefined): boolean {
  return !!reply && reply.usersAfter > 0;
}
