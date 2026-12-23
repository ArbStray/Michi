import { encodeNodeMentionToken } from './nodeMentionTokens';
import { encodePageMentionToken } from './pageMentionTokens';

/**
 * A chat node or a page (unified pages, docs/features/unified-pages.md); an
 * Artifact is mentioned as its page. `context`, an Artifact by its @name, is
 * only read: drafts and messages saved before keep it, and it goes as
 * `@name` text, which a send turns into the page token (typedArtifactMentions.ts).
 * `link`: a ticket or task a smart link names (its card's New thread), the
 * chip its id and refId its URL, which is what the message carries.
 */
export type MentionKind = 'context' | 'node' | 'page' | 'link' | 'skill';

export interface MentionRecord {
  /** Inclusive: index of the leading '@' in the textarea value. */
  start: number;
  /** Exclusive: index of the first char after the chip body. */
  end: number;
  kind: MentionKind;
  /** contextId for kind='context'; nodeId for kind='node'; pageId for kind='page'; skill id for kind='skill'; the URL for kind='link'. */
  refId: string;
  /** Display label (without leading @). What the chip renders. */
  label: string;
}

/**
 * Convert a draft `(value, mentions)` into the wire string sent to the agent.
 * Legacy context mentions are kept as `@<name>` (already in the value), node mentions
 * are rewritten to `@node:<encoded-id>`, page mentions to `@page:<encoded-id>` and
 * link mentions to their URL.
 * MentionRecord.refId stays unchanged.
 *
 * Assumes mentions are sorted by `start` and non-overlapping.
 */
export function expandMentions(value: string, mentions: MentionRecord[]): string {
  if (mentions.length === 0) return value;
  let out = '';
  let cursor = 0;
  for (const m of mentions) {
    out += value.slice(cursor, m.start);
    if (m.kind === 'context') {
      out += `@${m.label}`;
    } else if (m.kind === 'page') {
      out += encodePageMentionToken(m.refId);
    } else if (m.kind === 'link') {
      out += m.refId;
    } else if (m.kind === 'skill') {
      // Skills are selected with @ but use the same invocation wire format as
      // the existing / menu. The following text remains the skill arguments.
      out += `/${m.label}`;
    } else {
      out += encodeNodeMentionToken(m.refId);
    }
    cursor = m.end;
  }
  out += value.slice(cursor);
  return out;
}

type SentMention = { kind: string; refId: string; label: string };

const SPACED_WORD_CHAR = /[\p{L}\p{N}_]/u;
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/** Two characters of one word in a script written with spaces: "Plan|ned" joins, "Plan|的" and "Plan| " do not. */
const joinsWord = (before: string, after: string) =>
  [before, after].every((char) => SPACED_WORD_CHAR.test(char) && !UNSPACED.test(char));

/**
 * A sent message's text shows each chat and page it mentioned as @<label>.
 * To send it again (retry, edit), put the tokens back where a label stands
 * whole: the longest label first, so @Plan cuts into neither @Plan B nor
 * @Planned, and mentions that share a label take its places in the order
 * they were sent. Returns the mentions the text still has: a chat or page by
 * the tokens put back, any other kind by its @label in the text.
 */
export function restoreMentionTokens<M extends SentMention>(
  text: string,
  mentions: readonly M[] | undefined,
): { text: string; mentions: M[] } {
  const all = mentions ?? [];
  const byLabel = new Map<string, M[]>();
  for (const mention of all) {
    if ((mention.kind !== 'node' && mention.kind !== 'page') || !mention.label) continue;
    byLabel.set(mention.label, [...(byLabel.get(mention.label) ?? []), mention]);
  }
  const labels = [...byLabel.keys()].sort((a, b) => b.length - a.length);
  const uses = new Map<string, number>();
  const restored = new Set<M>();
  let out = '';
  let cursor = 0;
  let at = text.indexOf('@');
  while (at !== -1) {
    // A chip starts where the @ picker opens: anywhere but right after an ASCII letter, digit or `_`.
    const label = at > 0 && /[A-Za-z0-9_]/.test(text.charAt(at - 1)) ? undefined : labels.find((candidate) =>
      text.startsWith(candidate, at + 1) && !joinsWord(text.charAt(at + candidate.length), text.charAt(at + 1 + candidate.length)));
    if (!label) {
      at = text.indexOf('@', at + 1);
      continue;
    }
    const sharing = byLabel.get(label)!;
    const use = uses.get(label) ?? 0;
    uses.set(label, use + 1);
    const mention = sharing[Math.min(use, sharing.length - 1)]!;
    restored.add(mention);
    out += text.slice(cursor, at)
      + (mention.kind === 'page' ? encodePageMentionToken(mention.refId) : encodeNodeMentionToken(mention.refId));
    cursor = at + 1 + label.length;
    at = text.indexOf('@', cursor);
  }
  return {
    text: out + text.slice(cursor),
    mentions: all.filter((mention) => restored.has(mention)
      || (mention.kind !== 'node' && mention.kind !== 'page' && text.includes(`@${mention.label}`))),
  };
}
