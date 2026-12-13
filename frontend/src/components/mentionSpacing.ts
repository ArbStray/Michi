import type { Editor } from '@tiptap/react';
import { mentionMayStartAfter } from '../lib/typedArtifactMentions';

/**
 * The space an `@` typed at the caret needs before it. The @ picker opens
 * after anything but an ASCII letter, digit or `_` (MentionEditor), so only
 * there does the `@` need a space to stand apart; after Chinese, punctuation
 * or a space it goes straight on.
 */
export function spaceBeforeMention(editor: Editor): '' | ' ' {
  const before = editor.state.selection.$from.nodeBefore;
  if (!before || before.type.name === 'hardBreak') return '';
  if (!before.isText) return ' ';
  return mentionMayStartAfter(before.text ?? '') ? '' : ' ';
}
