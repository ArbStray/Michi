import { Extension, type Editor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

type Anchor = { from: number; to: number; partials: Map<string, string> };
const anchor = new PluginKey<Anchor | null>('composerDictation');
export const DictationDecoration = Extension.create({
  name: 'composerDictation',
  addProseMirrorPlugins() {
    return [new Plugin({
      key: anchor,
      state: {
        init: () => null,
        apply(tr, old: Anchor | null) {
          const next = tr.getMeta(anchor);
          if (next !== undefined) return next;
          if (!old || !tr.docChanged) return old;
          const from = tr.mapping.map(old.from);
          return { ...old, from, to: Math.max(from, tr.mapping.map(old.to, -1)) };
        },
      },
      props: { decorations(state) {
        const mark = anchor.getState(state);
        if (!mark?.partials.size) return null;
        return DecorationSet.create(state.doc, [Decoration.widget(mark.from, () => {
          const span = document.createElement('span');
          span.className = 'dictation-partial';
          span.textContent = Array.from(mark.partials.values()).join('');
          return span;
        })]);
      } },
    })];
  },
});

function boundarySpace(left: string, right: string) {
  const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
  const latin = /[\p{Script=Latin}\d]/u;
  const last = Array.from(left).pop() ?? '';
  const first = Array.from(right)[0] ?? '';
  return (cjk.test(last) && latin.test(first)) || (latin.test(last) && cjk.test(first)) ? ' ' : '';
}
export function beginDictationEdit(editor: Editor) {
  const { from, to } = editor.state.selection;
  editor.view.dispatch(editor.state.tr.setMeta(anchor, { from, to, partials: new Map() }));
  return {
    transcript(id: string, text: string, final: boolean) {
      if (editor.isDestroyed) return;
      const state = editor.state;
      const mark = anchor.getState(state);
      if (!mark) return;
      const partials = new Map(mark.partials);
      if (!final) {
        partials.set(id, text);
        editor.view.dispatch(state.tr.setMeta(anchor, { ...mark, partials }));
        return;
      }
      partials.delete(id);
      if (!text) {
        editor.view.dispatch(state.tr.setMeta(anchor, { ...mark, partials }));
        return;
      }
      const before = state.doc.resolve(mark.from).nodeBefore?.textContent ?? '';
      const after = state.doc.resolve(mark.to).nodeAfter?.textContent ?? '';
      const prefix = boundarySpace(before, text);
      const next = mark.from + prefix.length + text.length;
      const suffix = boundarySpace(text, after);
      const tr = closeHistory(state.tr).insertText(prefix + text + suffix, mark.from, mark.to);
      // The next final replaces this generated boundary space and recomputes
      // it against the following word. User-entered whitespace stays intact.
      editor.view.dispatch(tr.setMeta(anchor, { from: next, to: next + suffix.length, partials }));
      editor.view.dispatch(closeHistory(editor.state.tr));
    },
    clear() {
      if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(anchor, null));
    },
  };
}
