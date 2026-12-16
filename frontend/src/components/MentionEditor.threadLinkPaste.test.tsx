/**
 * A thread link (a thread's Copy link) pasted alone into a composer becomes
 * the thread's chip, the one @ inserts; anything else pasted stays text.
 */
import { createRef } from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import MentionEditor, { type MentionEditorHandle } from './MentionEditor';
import type { ChatNodeState } from '../state/chatTypes';
import type { MentionCandidates } from './mentionItems';
import type { MentionRecord } from '../lib/mentions';

const chat = (nodeId: string, extra: Partial<ChatNodeState> = {}): ChatNodeState => ({
  nodeId, kind: 'chat', chatId: nodeId, projectId: 'p1', title: '', followUps: [], status: 'idle', runtimeId: 'claude',
  messages: [{ id: `${nodeId}-m`, role: 'user', text: 'Plan the Tokyo trip', createdAt: 1 }] as ChatNodeState['messages'],
  ...extra,
});

const nodes: Record<string, ChatNodeState> = {
  tokyo: chat('tokyo', { title: 'Tokyo trip' }),
  untitled: chat('untitled'),
  gone: chat('gone', { title: 'Gone', deletedAt: 5 }),
  blank: chat('blank', { title: 'Blank', messages: [] }),
  current: chat('current', { title: 'This one' }),
};
const candidates = (): MentionCandidates => ({ sameTree: [], crossTree: [], node: (id) => nodes[id] });

async function renderEditor() {
  const ref = createRef<MentionEditorHandle>();
  const onChange = vi.fn<(next: { value: string; mentions: MentionRecord[] }) => void>();
  const view = render(<MentionEditor ref={ref} value="" mentions={[]} onChange={onChange} currentNodeId="current"
    artifacts={[]} onSubmit={() => {}} getMentionCandidates={candidates} />);
  await waitFor(() => expect(ref.current?.editor).toBeTruthy());
  return { view, editor: ref.current!.editor!, onChange };
}

/** A paste as the browser sends it: plain text on the clipboard, no files. */
function paste(target: Element, text: string): void {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { getData: (type: string) => (type === 'text/plain' ? text : ''), files: [], types: ['text/plain'], items: [] } });
  act(() => { target.dispatchEvent(event); });
}

const chips = (container: HTMLElement) => [...container.querySelectorAll('.mention-chip')].map((chip) => chip.textContent);
const mentionsOf = (onChange: ReturnType<typeof vi.fn>) => (onChange.mock.lastCall?.[0] as { mentions: MentionRecord[] } | undefined)?.mentions ?? [];

describe('MentionEditor — a pasted thread link', () => {
  it('becomes the thread’s chip, named as the @ menu names it, with a space after', async () => {
    const { view, editor, onChange } = await renderEditor();
    paste(editor.view.dom, '  michi://node/tokyo\n');
    expect(chips(view.container)).toEqual(['@Tokyo trip']);
    expect(mentionsOf(onChange)).toEqual([expect.objectContaining({ kind: 'node', refId: 'tokyo', label: 'Tokyo trip' })]);
    expect(editor.getText().endsWith(' ')).toBe(true);
    // Untitled: the start of its first message, as the @ menu shows it.
    paste(editor.view.dom, 'michi://node/untitled');
    expect(chips(view.container)).toEqual(['@Tokyo trip', '@Plan the Tokyo trip']);
  });

  it('stays text with anything else in the paste, for a message link, and for a thread this window does not hold', async () => {
    const { view, editor } = await renderEditor();
    for (const text of ['see michi://node/tokyo', 'michi://node/tokyo?message=m1', 'michi://node/tokyo michi://node/untitled', 'michi://node/unknown', 'michi://page/p1']) {
      act(() => { editor.commands.clearContent(); });
      paste(editor.view.dom, text);
      expect(chips(view.container)).toEqual([]);
      expect(editor.getText()).toBe(text);
    }
  });

  it('stays text for a thread in Trash, an empty one, and the conversation being written in', async () => {
    const { view, editor } = await renderEditor();
    for (const id of ['gone', 'blank', 'current']) {
      act(() => { editor.commands.clearContent(); });
      paste(editor.view.dom, `michi://node/${id}`);
      expect(chips(view.container)).toEqual([]);
      expect(editor.getText()).toBe(`michi://node/${id}`);
    }
  });

  it('stays text inside code', async () => {
    const { view, editor } = await renderEditor();
    act(() => { editor.commands.setContent('<pre><code>x</code></pre>'); editor.commands.focus('end'); });
    paste(editor.view.dom, 'michi://node/tokyo');
    expect(chips(view.container)).toEqual([]);
    expect(editor.getText()).toContain('michi://node/tokyo');
  });
});
