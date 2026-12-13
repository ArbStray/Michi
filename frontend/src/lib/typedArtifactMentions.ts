import type { ArtifactEntry } from '../state/chatTypes';
import { encodePageMentionToken } from './pageMentionTokens';

/**
 * A typed `@name` that names an Artifact with a page. The composer turns one
 * into a page chip as the user types past it (typedMentionChips.ts), and a
 * send turns any left in its text into a `@page:` token, so an Artifact is
 * always mentioned by its page, never by its name.
 *
 * The rules, for every script:
 * - text is compared folded: NFKC, so `＠` and `１１７` read as `@` and `117`,
 *   then lower case, as Artifact names are unique ignoring case;
 * - an `@` right after an ASCII letter, digit or `_` is an address (`a@b.com`);
 * - `@page:` and `@node:` tokens are identities already;
 * - the longest name that the text starts with wins, and a name may not stop
 *   right before an ASCII letter, digit, `_` or `-`, so `@notes-3` is not
 *   `notes`; a name may stop before any other character, Chinese included,
 *   since Chinese has no spaces between words;
 * - a name two Artifacts share once folded names neither.
 */

export type PagedArtifact = ArtifactEntry & { pageId: string };

const NAME_GOES_ON = /[A-Za-z0-9_-]/;
const WORD_BEFORE_AT = /[A-Za-z0-9_]/;
const ID_TOKEN = /^(?:page|node):/;
const CODE = /```[\s\S]*?```|`[^`\n]*`/g;

interface Folded {
  text: string;
  /** For each UTF-16 unit of `text`, the index in the source where its code point starts. */
  from: number[];
}

function fold(source: string): Folded {
  let text = '';
  const from: number[] = [];
  let index = 0;
  for (const char of source) {
    const folded = char.normalize('NFKC').toLowerCase();
    text += folded;
    for (let unit = 0; unit < folded.length; unit += 1) from.push(index);
    index += char.length;
  }
  return { text, from };
}

/** The Artifacts a typed name can mention, longest name first; names two of them share are left out. */
export function pagedArtifactNames(artifacts: readonly ArtifactEntry[]): Array<{ key: string; artifact: PagedArtifact }> {
  const byKey = new Map<string, PagedArtifact[]>();
  for (const artifact of artifacts) {
    if (!artifact.pageId) continue;
    const key = fold(artifact.name).text;
    if (!key) continue;
    byKey.set(key, [...(byKey.get(key) ?? []), artifact as PagedArtifact]);
  }
  return [...byKey]
    .filter(([, named]) => named.length === 1)
    .map(([key, named]) => ({ key, artifact: named[0] }))
    .sort((a, b) => b.key.length - a.key.length);
}

type Names = ReturnType<typeof pagedArtifactNames>;

/** The name a folded text names right after the `@` at `at`, and where it ends in the folded text. */
function nameAt(folded: Folded, at: number, names: Names): { artifact: PagedArtifact; end: number } | null {
  const rest = folded.text.slice(at + 1);
  if (ID_TOKEN.test(rest)) return null;
  for (const { key, artifact } of names) {
    if (!rest.startsWith(key)) continue;
    const end = at + 1 + key.length;
    // It ends where a source character ends, and the name does not go on.
    if (end < folded.text.length && folded.from[end] === folded.from[end - 1]) continue;
    if (NAME_GOES_ON.test(folded.text[end] ?? '')) continue;
    return { artifact, end };
  }
  return null;
}

/**
 * The Artifact `segment` mentions from its start, an `@` or `＠`, and how many
 * UTF-16 units of `segment` that mention covers. The caller has checked what
 * comes before the `@`.
 */
export function matchTypedArtifact(segment: string, names: Names): { artifact: PagedArtifact; length: number } | null {
  const folded = fold(segment);
  if (folded.text[0] !== '@') return null;
  const hit = nameAt(folded, 0, names);
  if (!hit) return null;
  return { artifact: hit.artifact, length: hit.end < folded.text.length ? folded.from[hit.end] : segment.length };
}

/** Whether an `@` after `before` (the text up to it) starts a mention rather than an address. */
export function mentionMayStartAfter(before: string): boolean {
  const last = Array.from(before).pop();
  return !last || !WORD_BEFORE_AT.test(fold(last).text);
}

/** Every typed mention of a paged Artifact in `text`, outside code, in order. */
export function findTypedArtifactMentions(text: string, artifacts: readonly ArtifactEntry[]): Array<{ start: number; end: number; artifact: PagedArtifact }> {
  const names = pagedArtifactNames(artifacts);
  if (!names.length || !/[@＠]/.test(text)) return [];
  const code = [...text.matchAll(CODE)].map((match) => [match.index, match.index + match[0].length] as const);
  const found: Array<{ start: number; end: number; artifact: PagedArtifact }> = [];
  let cursor = 0;
  for (let index = 0; index < text.length; index += 1) {
    if ((text[index] !== '@' && text[index] !== '＠') || index < cursor) continue;
    if (code.some(([from, to]) => index >= from && index < to)) continue;
    if (!mentionMayStartAfter(text.slice(0, index))) continue;
    const hit = matchTypedArtifact(text.slice(index), names);
    if (!hit) continue;
    found.push({ start: index, end: index + hit.length, artifact: hit.artifact });
    cursor = index + hit.length;
  }
  return found;
}

/** `text` with each typed mention of a paged Artifact as its `@page:` token, and the mentions it now carries. */
export function typedArtifactMentionsToTokens(
  text: string,
  artifacts: readonly ArtifactEntry[],
): { text: string; mentions: Array<{ kind: 'page'; refId: string; label: string }> } {
  const found = findTypedArtifactMentions(text, artifacts);
  if (!found.length) return { text, mentions: [] };
  let out = '';
  let cursor = 0;
  for (const { start, end, artifact } of found) {
    out += text.slice(cursor, start) + encodePageMentionToken(artifact.pageId);
    cursor = end;
  }
  out += text.slice(cursor);
  return { text: out, mentions: found.map(({ artifact }) => ({ kind: 'page' as const, refId: artifact.pageId, label: artifact.name })) };
}
