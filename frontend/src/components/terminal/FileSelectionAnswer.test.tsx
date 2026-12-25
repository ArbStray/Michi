import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatNodeState } from '../../state/chatTypes';

const H = vi.hoisted(() => ({ node: undefined as ChatNodeState | undefined, markdown: '' }));
vi.mock('../../state/chatStore', () => ({ useChatNode: () => H.node }));
vi.mock('./StreamingMarkdownContent', () => ({ default: ({ text }: { text: string }) => { H.markdown = text; return <div>{text}</div>; } }));

import FileSelectionAnswer, { placeFileSelectionAnswer } from './FileSelectionAnswer';

function anchoredRange() {
  const container = document.createElement('div');
  const text = document.createTextNode('selected words');
  container.append(text);
  document.body.append(container);
  Object.defineProperty(container, 'getBoundingClientRect', { value: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }) });
  const range = document.createRange();
  range.selectNodeContents(text);
  Object.defineProperty(range, 'getClientRects', { value: () => [{ left: 300, top: 240, right: 390, bottom: 260, width: 90, height: 20 }] });
  return { container, range };
}

beforeEach(() => {
  H.markdown = '';
  H.node = { nodeId: 'n1', projectId: 'p1', kind: 'chat', chatId: 'n1', status: 'streaming', messages: [], followUps: [] };
});

describe('FileSelectionAnswer', () => {
  it('stays above the selected passage and streams the answer in place', () => {
    const { container, range } = anchoredRange();
    const onClose = vi.fn();
    const onOpenChat = vi.fn();
    const view = render(<FileSelectionAnswer nodeId="n1" question="Why?" range={range} containerRef={{ current: container }} onClose={onClose} onOpenChat={onOpenChat} />);
    expect(screen.getByRole('dialog', { name: 'AI answer for selection' }).getAttribute('style')).toContain('translateY(-100%)');
    const loading = screen.getByRole('status', { name: 'Loading' });
    expect(loading.querySelectorAll('.typing-dot')).toHaveLength(3);
    expect(screen.queryByText('Thinking…')).toBeNull();
    expect(screen.queryByText('Starting…')).toBeNull();
    H.node = { ...H.node!, status: 'idle', messages: [{ id: 'a1', role: 'assistant', text: '', toolCalls: [], streaming: false, blocks: [{ id: 'b1', kind: 'answer', rawText: 'The answer streams here.' }] }] };
    view.rerender(<FileSelectionAnswer nodeId="n1" question="Why?" range={range} containerRef={{ current: container }} onClose={onClose} onOpenChat={onOpenChat} />);
    expect(H.markdown).toBe('The answer streams here.');
    fireEvent.click(screen.getByRole('button', { name: 'Open full chat' }));
    expect(onOpenChat).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Close inline answer' }));
    expect(onClose).toHaveBeenCalledOnce();
    view.unmount();
    container.remove();
  });

  it('shows a failed inline turn without navigating away', () => {
    const { container, range } = anchoredRange();
    H.node = { ...H.node!, status: 'error', error: 'Runtime unavailable.' };
    const view = render(<FileSelectionAnswer nodeId="n1" question="Why?" range={range} containerRef={{ current: container }} onClose={vi.fn()} onOpenChat={vi.fn()} />);
    expect(screen.getByRole('status').textContent).toBe('Runtime unavailable.');
    expect(screen.getByRole('dialog', { name: 'AI answer for selection' })).toBeTruthy();
    view.unmount();
    container.remove();
  });

  it('places near the top below the selection and clamps horizontally', () => {
    expect(placeFileSelectionAnswer({ left: -20, right: 70, top: 20, bottom: 40, width: 90, height: 20 }, 320)).toEqual({
      left: 12, top: 50, width: 296, above: false,
    });
  });
});
