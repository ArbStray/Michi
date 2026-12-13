import { createRef } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { JSONContent } from '@tiptap/react';
import MentionEditor, { type MentionEditorHandle } from './MentionEditor';
import type { ArtifactEntry } from '../state/chatTypes';

const artifact = (name: string): ArtifactEntry => ({ id: `c-${name}`, name, filePath: `${name}.md`, source: 'user', createdAt: 1, updatedAt: 1, pageId: `pg-ctx-${name}` });
const ARTIFACTS = [artifact('notes'), artifact('notes-2'), artifact('云岛'), artifact('云岛花园123处')];

async function editor(onChange = vi.fn()) {
  const ref = createRef<MentionEditorHandle>();
  render(<MentionEditor ref={ref} value="" mentions={[]} onChange={onChange} currentNodeId="current" onSubmit={vi.fn()} artifacts={ARTIFACTS} />);
  await waitFor(() => expect(ref.current?.editor).toBeTruthy());
  return ref.current!.editor!;
}

/** Type `text` one piece at a time, as keystrokes arrive, and let the chips land. */
async function type(ed: NonNullable<MentionEditorHandle['editor']>, ...pieces: string[]) {
  for (const piece of pieces) {
    await act(async () => { ed.commands.insertContent(piece); await Promise.resolve(); });
  }
}

/** The paragraph as text runs and chips. */
function runs(ed: NonNullable<MentionEditorHandle['editor']>): Array<string | { chip: string; refId: string; kind: string }> {
  const paragraph = (ed.getJSON().content ?? [])[0] as JSONContent | undefined;
  return (paragraph?.content ?? []).map((node) => (node.type === 'mention'
    ? { chip: String(node.attrs?.label), refId: String(node.attrs?.refId), kind: String(node.attrs?.kind) }
    : node.text ?? ''));
}

describe('typed @names become page chips', () => {
  it('turns the longest name into its page chip once a space follows it', async () => {
    const ed = await editor();
    await type(ed, '看 @notes-2', ' ');
    expect(runs(ed)).toEqual(['看 ', { chip: 'notes-2', refId: 'pg-ctx-notes-2', kind: 'page' }, ' ']);
  });

  it('shows how much of a Chinese run is the name', async () => {
    const ed = await editor();
    await type(ed, '@云岛花园的评分', '，');
    expect(runs(ed)).toEqual([{ chip: '云岛', refId: 'pg-ctx-云岛', kind: 'page' }, '花园的评分，']);
  });

  it('leaves a name that goes on, and an address, as text', async () => {
    const ed = await editor();
    await type(ed, '@notes-3', ' ', 'a@notes', ' ');
    expect(runs(ed)).toEqual(['@notes-3 a@notes ']);
  });

  it('reports the chip as a page mention to the draft', async () => {
    const onChange = vi.fn();
    const ed = await editor(onChange);
    await type(ed, '@notes', ' ');
    await waitFor(() => expect(onChange.mock.calls.at(-1)?.[0].mentions).toEqual([
      expect.objectContaining({ kind: 'page', refId: 'pg-ctx-notes', label: 'notes' }),
    ]));
  });

  it('undoes the chip alone, and does not make it again', async () => {
    const ed = await editor();
    await type(ed, '@notes', ' ');
    expect(runs(ed)).toEqual([{ chip: 'notes', refId: 'pg-ctx-notes', kind: 'page' }, ' ']);
    await act(async () => { ed.commands.undo(); await Promise.resolve(); });
    expect(runs(ed)).toEqual(['@notes ']);
    await type(ed, 'more', '.');
    expect(runs(ed)).toEqual(['@notes more.']);
  });

  it('opens the picker after Chinese', async () => {
    const ed = await editor();
    await type(ed, '看看@');
    await waitFor(() => expect(screen.getByRole('listbox')).toBeTruthy());
  });
});
