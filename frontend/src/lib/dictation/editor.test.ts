// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { beginDictationEdit, DictationDecoration } from './editor';

it('anchors revisions across edits and replaces the original selection in one undo step', () => {
  const editor = new Editor({ extensions: [StarterKit, DictationDecoration], content: '<p>我old话</p>' });
  try {
    editor.commands.setTextSelection({ from: 2, to: 5 });
    const speech = beginDictationEdit(editor);
    editor.commands.insertContentAt(1, '嗯');
    speech.transcript('r', 'test。', false);
    speech.transcript('r', 'test，', false);
    expect(editor.view.dom.querySelector('.dictation-partial')?.textContent).toBe('test，');
    expect(editor.getText()).toBe('嗯我old话');
    speech.transcript('r', 'test', true);
    expect(editor.getText()).toBe('嗯我 test 话');
    speech.transcript('r2', '好了', true);
    expect(editor.getText()).toBe('嗯我 test 好了话');
    speech.clear();
    editor.commands.undo();
    expect(editor.getText()).toBe('嗯我 test 话');
    editor.commands.undo();
    expect(editor.getText()).toBe('嗯我old话');
  } finally { editor.destroy(); }
});
