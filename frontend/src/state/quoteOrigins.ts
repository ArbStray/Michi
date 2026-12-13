import type { ChatMessage, ChatNodeState, ProjectEdge } from './chatTypes';
import { visibleMessageText } from './assistantBlocks';
import { conversationTitle, markdownPlain } from './branchAnchors';
import { replyQuoteKey, type ReplyQuote } from './replyQuotes';
import { isBranchEdge } from './tree';

/**
 * Where a sent quote's passage is, so its row can go back there: the reply of
 * the parent the branch was made from (the branch's first message), or an
 * earlier reply of the same conversation.
 */
export interface QuoteOrigin {
  where: 'parent' | 'above';
  /** The conversation that holds the passage. */
  nodeId: string;
  /** The reply that holds it; absent once a retry took that reply away. */
  messageId?: string;
  /** The passage's mark there: BranchQuoteMarks keys a branch's by the branch, a reply quote's by its row. */
  markKey: string;
  /** The parent's name. */
  title?: string;
  /** When that reply was written. */
  at?: number;
  /** Words around the passage in that reply, when they could be found. */
  context?: PassageContext;
}

export interface PassageContext {
  before: string;
  after: string;
  /** The reply goes on past the words shown. */
  moreBefore: boolean;
  moreAfter: boolean;
}

/** About a line of the hover card on either side. */
const CONTEXT_CHARS = 70;

/**
 * The words around `passage` in a reply's text, for recognising where it
 * sits. Matched on plain words with whitespace collapsed, as a selection
 * reports its own breaks; null when the passage is not found (it crossed
 * into UI text, or Markdown renders it differently).
 */
export function passageContext(reply: string, passage: string, chars = CONTEXT_CHARS): PassageContext | null {
  const want = passage.replace(/\s+/g, ' ').trim();
  if (!want) return null;
  const plain = markdownPlain(reply);
  const at = plain.indexOf(want);
  if (at < 0) return null;
  const from = Math.max(0, at - chars);
  const to = Math.min(plain.length, at + want.length + chars);
  let before = plain.slice(from, at);
  let after = plain.slice(at + want.length, to);
  // Cut at a word, never through one.
  if (from > 0) before = before.replace(/^\S*\s/, '');
  if (to < plain.length) after = after.replace(/\s\S*$/, '');
  return { before, after, moreBefore: from > 0, moreAfter: to < plain.length };
}

const contexts = new WeakMap<ChatMessage, Map<string, PassageContext | null>>();

/** passageContext of a stored reply, kept per reply object: a streaming tail would recompute it every chunk. */
function contextIn(reply: ChatMessage, passage: string): PassageContext | undefined {
  let known = contexts.get(reply);
  if (!known) {
    known = new Map();
    contexts.set(reply, known);
  }
  if (!known.has(passage)) known.set(passage, passageContext(visibleMessageText(reply), passage));
  return known.get(passage) ?? undefined;
}

/**
 * The branch's quote, when its first message quotes a passage of the reply it
 * was made from (the same message and edge buildAnchorMap underlines in the
 * parent). A parent in Trash has nothing to go back to.
 */
export function branchQuoteOrigin(
  nodeId: string,
  edges: readonly ProjectEdge[],
  nodes: Record<string, ChatNodeState | undefined>,
): { messageId: string; origin: QuoteOrigin } | null {
  const first = nodes[nodeId]?.messages[0];
  if (first?.role !== 'user' || !first.quotedText?.trim() || first.quoteSource) return null;
  // The branch edge names the parent, as it does for buildAnchorMap.
  const edge = edges.find((e) => e.target === nodeId && isBranchEdge(e));
  const parent = edge ? nodes[edge.source] : undefined;
  if (!edge || !parent || parent.deletedAt) return null;
  const reply = edge.anchorMessageId ? parent.messages.find((m) => m.id === edge.anchorMessageId) : undefined;
  const context = reply ? contextIn(reply, first.quotedText) : undefined;
  return {
    messageId: first.id,
    origin: {
      where: 'parent',
      nodeId: parent.nodeId,
      ...(edge.anchorMessageId ? { messageId: edge.anchorMessageId } : {}),
      markKey: nodeId,
      title: conversationTitle(parent),
      ...(reply?.createdAt ? { at: reply.createdAt } : {}),
      ...(context ? { context } : {}),
    },
  };
}

const NO_ORIGINS: ReadonlyMap<string, QuoteOrigin> = new Map();

/**
 * Each sent quote of an earlier reply here, by the message that sent it: the
 * reply replyQuotesByMessage placed it in.
 */
export function sameChatQuoteOrigins(
  nodeId: string,
  messages: readonly ChatMessage[],
  replyQuotes: ReadonlyMap<string, readonly ReplyQuote[]>,
): ReadonlyMap<string, QuoteOrigin> {
  if (replyQuotes.size === 0) return NO_ORIGINS;
  const replyOf = new Map<string, string>();
  for (const [replyId, quotes] of replyQuotes) {
    for (const q of quotes) if (q.kind === 'quote' && !q.pending) replyOf.set(q.key, replyId);
  }
  if (replyOf.size === 0) return NO_ORIGINS;
  const byId = new Map(messages.map((m) => [m.id, m]));
  const out = new Map<string, QuoteOrigin>();
  for (const m of messages) {
    if (m.role !== 'user' || !m.quotedText || m.quoteSource) continue;
    const markKey = replyQuoteKey(m.id, 'quote');
    const replyId = replyOf.get(markKey);
    const reply = replyId ? byId.get(replyId) : undefined;
    if (!reply) continue;
    const context = contextIn(reply, m.quotedText);
    out.set(m.id, {
      where: 'above',
      nodeId,
      messageId: reply.id,
      markKey,
      ...(reply.createdAt ? { at: reply.createdAt } : {}),
      ...(context ? { context } : {}),
    });
  }
  return out;
}

export function quoteOriginEqual(a: QuoteOrigin | undefined, b: QuoteOrigin | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.where === b.where && a.nodeId === b.nodeId && a.messageId === b.messageId && a.markKey === b.markKey
    && a.title === b.title && a.at === b.at
    && a.context?.before === b.context?.before && a.context?.after === b.context?.after
    && a.context?.moreBefore === b.context?.moreBefore && a.context?.moreAfter === b.context?.moreAfter;
}
