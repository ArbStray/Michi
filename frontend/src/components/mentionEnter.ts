import { Extension, type Editor } from '@tiptap/react';
import { DUR } from '../motion/tokens';
import { prefersReducedMotion } from '../hooks/useReducedMotion';
import { lastInputWasKeyboard } from '../lib/inputModality';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

/**
 * A chip picked from the @ menu grows out of the query it replaces instead of
 * appearing whole. For one beat the new mention node carries
 * `.mention-chip--enter` (index.css): the chip takes its full width at once,
 * its fill opens from the typed query's width to the whole label, and the
 * typed `@query` (drawn from `data-from`) fades into the label.
 *
 * It is a node decoration, so ProseMirror owns the class and attributes and
 * maps them through any typing that follows; the chip's own DOM is the one
 * renderHTML always makes.
 */

/** How long the decoration stays: the animation's length plus a frame. */
export const MENTION_ENTER_MS = 380;

type EnterMeta = { pos: number; from: string; width: number } | 'clear';

export const mentionEnterKey = new PluginKey<DecorationSet>('mentionEnter');

const citationKey = new PluginKey<DecorationSet>('citationLanding');

export const MentionEnter = Extension.create({
  name: 'mentionEnter',
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: citationKey,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, set) {
            const mapped = set.map(tr.mapping, tr.doc);
            const meta = tr.getMeta(citationKey);
            if (!meta) return mapped;
            if (meta.clear) return mapped.remove(mapped.find(undefined, undefined, spec => spec.id === meta.clear));
            return mapped.add(tr.doc, [Decoration.inline(meta.from, meta.to, { class: 'composer-citation-landing' }, { id: meta.id })]);
          },
        },
        props: { decorations: state => citationKey.getState(state) },
      }),
      new Plugin<DecorationSet>({
        key: mentionEnterKey,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, set) {
            const meta = tr.getMeta(mentionEnterKey) as EnterMeta | undefined;
            if (meta === 'clear') return DecorationSet.empty;
            const mapped = set.map(tr.mapping, tr.doc);
            if (!meta) return mapped;
            const node = tr.doc.nodeAt(meta.pos);
            if (node?.type.name !== 'mention') return mapped;
            return DecorationSet.create(tr.doc, [
              Decoration.node(meta.pos, meta.pos + node.nodeSize, {
                class: 'mention-chip--enter',
                'data-from': meta.from,
                style: `--mention-from-w: ${Math.max(0, Math.round(meta.width))}px`,
              }),
            ]);
          },
        },
        props: {
          decorations: (state) => mentionEnterKey.getState(state),
        },
      }),
    ];
  },
});

/**
 * Marks the mention just inserted at `pos` as entering, then clears the mark
 * once it has played. Call straight after the insert, before the browser
 * paints, so the chip's first frame already carries the mark.
 */
export function markMentionEnter(editor: Editor, pos: number, from: string, width: number): void {
  const { tr } = editor.state;
  editor.view.dispatch(tr.setMeta(mentionEnterKey, { pos, from, width } satisfies EnterMeta));
  window.setTimeout(() => {
    if (editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta(mentionEnterKey, 'clear' satisfies EnterMeta));
  }, MENTION_ENTER_MS);
}

/**
 * Cite an Artifact at the caret: its page as a chip when it has one, the way
 * the @ menu inserts it; otherwise `@name` as plain text, where only the
 * transient decoration carries the landing tint.
 */
export function insertCitation(editor: Editor, name: string, prefix: string, pageId?: string) {
  if (pageId) {
    editor.chain().insertContent([
      ...(prefix ? [{ type: 'text', text: prefix }] : []),
      { type: 'mention', attrs: { refId: pageId, label: name, kind: 'page' } },
      { type: 'text', text: ' ' },
    ]).run();
    return;
  }
  const from = editor.state.selection.from + prefix.length;
  const text = `${prefix}@${name} `;
  const tr = editor.state.tr.insertText(text);
  const animate = !prefersReducedMotion() && !lastInputWasKeyboard();
  const id = Symbol();
  if (animate) tr.setMeta(citationKey, { from, to: from + text.length - prefix.length, id });
  editor.view.dispatch(tr);
  if (animate) window.setTimeout(() => {
    if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(citationKey, { clear: id }));
  }, (DUR.slow * 2 + DUR.enter) * 1000);
}
