import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ChatNodeState } from '../../state/chatTypes';
import { mergeSourcesOf, sameMergeSources, type MergeSource } from '../../state/mergeSources';
import { MergeSourcesLine } from './MergeSourcesLine';

const src = (nodeId: string, title: string, extra: Partial<MergeSource> = {}): MergeSource =>
  ({ nodeId, title, ask: null, messages: 2, gone: false, ...extra });

describe('MergeSourcesLine', () => {
  it('names the sources on one source line, not a block of its own', () => {
    const { container } = render(<MergeSourcesLine sources={[src('a', '竞品分析'), src('b', '用户研究')]} onMentionClick={vi.fn()} />);
    expect(container.querySelector('.t-fold-line')?.textContent).toBe('Merged 竞品分析 and 用户研究');
    expect(container.textContent).not.toMatch(/synthesizing/);
    expect(container.querySelector('.t-pre-block')).toBeNull();
  });

  it('opens a source by its name without folding the line', () => {
    const open = vi.fn();
    render(<MergeSourcesLine sources={[src('a', '竞品分析'), src('b', '用户研究')]} onMentionClick={open} />);
    fireEvent.click(screen.getByRole('button', { name: '用户研究' }));
    expect(open).toHaveBeenCalledWith('用户研究', 'node', 'b');
    expect(screen.getByRole('button', { name: 'Merged 竞品分析 and 用户研究' }).getAttribute('aria-expanded')).toBe('false');
  });

  it('unfolds what each source asked and how many messages came along', () => {
    const { container } = render(<MergeSourcesLine onMentionClick={vi.fn()}
      sources={[src('a', '竞品分析', { ask: '现在的相机 App 怎么处理拍月亮？' }), src('b', '用户研究', { messages: 1 })]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Merged 竞品分析 and 用户研究' }));
    const rows = [...container.querySelectorAll('.mm-merge-source')].map((row) => row.textContent);
    expect(rows).toEqual(['竞品分析现在的相机 App 怎么处理拍月亮？2 messages', '用户研究1 message']);
  });

  it('names a deleted source without a link', () => {
    render(<MergeSourcesLine sources={[src('a', '竞品分析'), src('b', 'Deleted thread', { gone: true })]} onMentionClick={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Deleted thread' })).toBeNull();
    expect(screen.getByRole('button', { name: '竞品分析' })).toBeTruthy();
  });

  it('counts the rest past three names', () => {
    const { container } = render(<MergeSourcesLine onMentionClick={vi.fn()}
      sources={['A', 'B', 'C', 'D', 'E'].map((t) => src(t, t))} />);
    expect(container.querySelector('.t-fold-line')?.textContent).toBe('Merged A, B, C and 2 more');
  });

  it('draws nothing for a thread that merged nothing', () => {
    const { container } = render(<MergeSourcesLine sources={[]} />);
    expect(container.firstChild).toBeNull();
  });
});

describe('mergeSourcesOf', () => {
  const node = (nodeId: string, extra: Partial<ChatNodeState>): ChatNodeState =>
    ({ nodeId, title: nodeId, messages: [], messagesLoaded: true, ...extra }) as unknown as ChatNodeState;
  const nodes = {
    m: node('m', { mergeSources: ['a', 'b', 'x'] }),
    a: node('a', { title: '竞品分析', messages: [{ id: 'q', role: 'user', text: '怎么拍月亮？' }, { id: 'r', role: 'assistant', text: '…' }] as ChatNodeState['messages'] }),
    b: node('b', { title: '用户研究', deletedAt: 1 } as Partial<ChatNodeState>),
  };

  it('reads each source title, first question and count, and marks the deleted and unknown ones', () => {
    expect(mergeSourcesOf(nodes, 'm', () => '')).toEqual([
      { nodeId: 'a', title: '竞品分析', ask: '怎么拍月亮？', messages: 2, gone: false },
      { nodeId: 'b', title: '用户研究', ask: null, messages: 0, gone: true },
      { nodeId: 'x', title: 'Deleted thread', ask: null, messages: 0, gone: true },
    ]);
    expect(mergeSourcesOf(nodes, 'a', () => '')).toEqual([]);
  });

  it('stays equal while nothing the line shows changes', () => {
    const first = mergeSourcesOf(nodes, 'm', () => '');
    expect(sameMergeSources(first, mergeSourcesOf(nodes, 'm', () => ''))).toBe(true);
    expect(sameMergeSources(first, mergeSourcesOf({ ...nodes, a: { ...nodes.a, title: '竞品' } }, 'm', () => ''))).toBe(false);
  });
});
