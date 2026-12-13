import { Extension, type Editor } from '@tiptap/react';
import type { Transaction } from '@tiptap/pm/state';
import { closeHistory } from '@tiptap/pm/history';
import type { ArtifactEntry } from '../state/chatTypes';
import { matchTypedArtifact, mentionMayStartAfter, pagedArtifactNames } from '../lib/typedArtifactMentions';

/**
 * A typed `@name` of an Artifact with a page becomes that page's chip once the
 * user types a space or punctuation after it, so they see before sending what
 * the message will mention (typedArtifactMentions.ts has the matching rules).
 * In `@云岛花园的评分，` only `@云岛` turns into a chip when 云岛 is the
 * Artifact, which shows the rest is not part of the name.
 *
 * Each `@` is looked at once, when the first such character follows it, and
 * the chip is its own undo step: undoing it leaves the text, and the text is
 * not turned back. Pasted text, text typed inside code and text an IME is
 * still composing stay as they are; a send turns what is left into tokens.
 */

/** What ends a typed name: white space, punctuation or a symbol, except the `-` and `_` names hold and an `@`. */
const ENDS_NAME = /^[\s\p{P}\p{S}]$/u;
const NAME_CHARS_IN_ENDS = new Set(['-', '_', '@', '＠']);
const LEAF = '\ufffc';
const CONVERTED = 'typedMentionChip';

function endsName(char: string | undefined): boolean {
  return !!char && ENDS_NAME.test(char) && !NAME_CHARS_IN_ENDS.has(char);
}

function skips(transaction: Transaction): boolean {
  return !transaction.docChanged
    || !!transaction.getMeta(CONVERTED)
    || !!transaction.getMeta('history$')
    || !!transaction.getMeta('paste')
    || transaction.getMeta('uiEvent') === 'paste'
    || transaction.getMeta('uiEvent') === 'drop'
    || !!transaction.getMeta('preventUpdate')
    || transaction.getMeta('addToHistory') === false;
}

/** The chip the text just before the caret should become: its range and Artifact, or null. */
export function typedChipAtCaret(editor: Editor, artifacts: readonly ArtifactEntry[]): { from: number; to: number; artifact: { pageId: string; name: string } } | null {
  const { selection } = editor.state;
  if (!selection.empty) return null;
  const $from = selection.$from;
  if (!$from.parent.isTextblock || $from.parent.type.spec.code) return null;
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, LEAF);
  const ending = Array.from(before).pop();
  if (!endsName(ending)) return null;
  const run = before.slice(0, before.length - ending!.length);
  const at = Math.max(run.lastIndexOf('@'), run.lastIndexOf('＠'));
  if (at < 0) return null;
  const segment = run.slice(at);
  // Only the `@` the name just ended: one already passed went by its own ending.
  if (Array.from(segment.slice(1)).some((char) => char === LEAF || endsName(char))) return null;
  if (!mentionMayStartAfter(run.slice(0, at))) return null;
  const hit = matchTypedArtifact(segment, pagedArtifactNames(artifacts));
  if (!hit) return null;
  const from = $from.start() + at;
  const to = from + hit.length;
  const code = editor.schema.marks.code;
  if (code && editor.state.doc.rangeHasMark(from, to, code)) return null;
  return { from, to, artifact: hit.artifact };
}

export interface TypedMentionChipsOptions {
  /** The workspace's Artifacts, read when a name ends. */
  artifacts: () => readonly ArtifactEntry[];
}

export const TypedMentionChips = Extension.create<TypedMentionChipsOptions>({
  name: 'typedMentionChips',

  addOptions() {
    return { artifacts: () => [] };
  },

  onTransaction({ editor, transaction }) {
    if (skips(transaction) || editor.view.composing) return;
    const chip = typedChipAtCaret(editor, this.options.artifacts());
    if (!chip) return;
    const typed = editor.state.doc.textBetween(chip.from, chip.to);
    const mention = editor.schema.nodes.mention;
    if (!mention) return;
    // Its own transaction after this one, so undo takes the chip back alone.
    queueMicrotask(() => {
      if (editor.isDestroyed || editor.state.doc.textBetween(chip.from, chip.to) !== typed) return;
      const tr = closeHistory(editor.state.tr)
        .replaceWith(chip.from, chip.to, mention.create({ refId: chip.artifact.pageId, label: chip.artifact.name, kind: 'page' }))
        .setMeta(CONVERTED, true);
      editor.view.dispatch(tr);
    });
  },
});
