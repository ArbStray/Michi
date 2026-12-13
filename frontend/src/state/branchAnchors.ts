import { deriveConversationTitle } from 'michi-shared';
import type { ChatMessage, ChatNodeState, ProjectEdge } from './chatTypes';
import { visibleMessageText } from './assistantBlocks';
import { nodeMessageCount } from './nodeMessageCount';
import { isBranchEdge } from './tree';

// Task 2 will widen ProjectEdge itself; this private alias keeps tsc green until then.
type EdgeWithAnchor = ProjectEdge & { anchorMessageId?: string; createdAt?: number };

export interface ChildAnchor {
  childNodeId: string;
  title: string;
  automaticallyNamed?: boolean;
  /** Child transcript message count, captured by the structural anchor selector. */
  messageCount?: number;
  /** From edge.createdAt — set at fork time, NOT from child's first message. */
  createdAt: number;
  status: ChatNodeState['status'];
  quotedText?: string;
  /** The child's first message: what the user asked, on one line, cut short. */
  question?: string;
  /** The reply to that question once it has finished, as plain text, cut short. */
  reply?: string;
}

const QUESTION_CHARS = 160;
export const BRANCH_TITLE_CHARS = 40;
const REPLY_CHARS = 180;

/** A conversation's name: its title, else its first question. */
export function conversationTitle(n: ChatNodeState): string {
  return (
    n.title ||
    deriveConversationTitle(n.messages.find((m) => m.role === 'user')?.text, BRANCH_TITLE_CHARS) ||
    'Untitled'
  );
}

function cut(words: string, limit: number): string | undefined {
  if (!words) return undefined;
  return words.length > limit ? `${words.slice(0, limit).trimEnd()}…` : words;
}

/** Markdown down to its words, on one line. Underscores inside a word (snake_case) stay. */
export function markdownPlain(text: string): string {
  return text
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s?)/gm, '')
    .replace(/[*`~|]+/g, '')
    .replace(/(^|[^\p{L}\p{N}_])_+|_+(?=[^\p{L}\p{N}_]|$)/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function markdownWords(text: string, limit: number): string | undefined {
  return cut(markdownPlain(text.slice(0, limit * 4)), limit);
}

/**
 * The child's opening exchange: the question its first message asked and the
 * reply to it. A reply still streaming is left out: the anchor map is read at
 * structural rhythm, so a live reply would show whatever text it had at the
 * last structural change.
 */
function openingExchange(n: ChatNodeState): { question?: string; reply?: string } {
  const asked = n.messages.findIndex((m) => m.role === 'user');
  if (asked < 0) return {};
  const question = cut(n.messages[asked].text.replace(/\s+/g, ' ').trim(), QUESTION_CHARS);
  const answered = n.messages.findIndex((m, i) => i > asked && m.role === 'assistant');
  if (answered < 0) return { question };
  const answer = n.messages[answered];
  const live = n.status === 'streaming' && answered === n.messages.length - 1;
  if (answer.streaming || live) return { question };
  return { question, reply: markdownWords(visibleMessageText(answer), REPLY_CHARS) };
}

export function buildAnchorMap(
  parentNodeId: string,
  edges: readonly EdgeWithAnchor[],
  nodes: Record<string, ChatNodeState | undefined>,
): Map<string, ChildAnchor[]> {
  const parent = nodes[parentNodeId];
  if (!parent) return new Map();
  const liveMsgIds = new Set(parent.messages.map((m) => m.id));
  const out = new Map<string, ChildAnchor[]>();
  for (const e of edges) {
    if (e.source !== parentNodeId) continue;
    if (!isBranchEdge(e)) continue;
    if (!e.anchorMessageId || !liveMsgIds.has(e.anchorMessageId)) continue;
    const child = nodes[e.target];
    if (!child || child.deletedAt) continue;
    const arr = out.get(e.anchorMessageId) ?? [];
    arr.push({
      childNodeId: child.nodeId,
      title: conversationTitle(child),
      ...(child.automaticTitle && child.automaticTitle === child.title ? { automaticallyNamed: true } : {}),
      messageCount: nodeMessageCount(child),
      createdAt: e.createdAt ?? 0,
      status: child.status,
      quotedText: child.messages[0]?.quotedText,
      ...openingExchange(child),
    });
    out.set(e.anchorMessageId, arr);
  }
  for (const arr of out.values()) arr.sort((a, b) => a.createdAt - b.createdAt);
  return out;
}

export function cleanupOrphanedAnchors(
  edges: readonly EdgeWithAnchor[],
  parentNodeId: string,
  liveMsgIds: ReadonlySet<string>,
): EdgeWithAnchor[] {
  let changed = false;
  const next = edges.map((e) => {
    if (e.source !== parentNodeId) return e;
    if (!isBranchEdge(e)) return e;
    if (!e.anchorMessageId) return e;
    if (liveMsgIds.has(e.anchorMessageId)) return e;
    changed = true;
    const { anchorMessageId: _drop, ...rest } = e;
    return rest;
  });
  return changed ? next : (edges as EdgeWithAnchor[]);
}

/** The messages a retry or edit-and-resend keeps; the `retry-trim` reducer applies the same cut. */
export function retryTrimmedMessages(
  messages: readonly ChatMessage[],
  fromIndex: number | undefined,
): readonly ChatMessage[] {
  if (fromIndex != null) return messages.slice(0, fromIndex);
  const len = messages.length;
  if (len >= 2 && messages[len - 1].role === 'assistant' && messages[len - 2].role === 'user') {
    return messages.slice(0, len - 2);
  }
  if (len >= 1 && messages[len - 1].role === 'assistant') return messages.slice(0, len - 1);
  return messages;
}

/** Ids that survive `retry-trim`, for anchor cleanup computed before the dispatch. */
export function computeSurvivingMessageIds(
  messages: readonly ChatMessage[],
  fromIndex: number | undefined,
): Set<string> {
  return new Set(retryTrimmedMessages(messages, fromIndex).map((m) => m.id));
}

/** A display hand-off between the user row being trimmed and one particular send. */
export interface RerunReplacement {
  nodeId: string;
  rowKey: string;
  replacedId: string;
  at: number;
  /** Latest surviving user row if the trim commits before the send. */
  previousUserKey: string | null;
  userMessageId: string;
  /** The send stopped, was refused, or ran as a command without a user row. */
  signal: AbortSignal;
}

export function rerunReplacement(
  nodeId: string,
  messages: readonly ChatMessage[],
  fromIndex: number | undefined,
  userMessageId: string,
  signal: AbortSignal,
): RerunReplacement | null {
  const surviving = retryTrimmedMessages(messages, fromIndex);
  const kept = surviving.length;
  const replaced = messages[kept];
  if (!replaced || replaced.role !== 'user') return null;
  const previousUser = surviving.findLast(m => m.role === 'user');
  return {
    nodeId,
    rowKey: replaced.clientKey ?? replaced.id,
    replacedId: replaced.id,
    at: kept,
    previousUserKey: previousUser?.clientKey ?? previousUser?.id ?? null,
    userMessageId,
    signal,
  };
}

// Announced before the trim, while listening panes can still capture their rows.
// A transcript opened later mounts the replacement as ordinary settled history.
type RerunListener = (rerun: RerunReplacement) => void;
const rerunListeners = new Set<RerunListener>();

export function announceRerun(rerun: RerunReplacement): void {
  for (const listener of [...rerunListeners]) listener(rerun);
}

export function onRerun(listener: RerunListener): () => void {
  rerunListeners.add(listener);
  return () => { rerunListeners.delete(listener); };
}
