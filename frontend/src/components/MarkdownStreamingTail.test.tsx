import { act, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  MarkdownStreamingTail,
  MarkdownStreamingTailProvider,
} from './MarkdownStreamingTail';
import { computeTailRemend } from '../lib/inlineStreamRemend';

describe('MarkdownStreamingTail', () => {
  it('animates only the newest tail characters', () => {
    const { container, rerender } = render(
      <MarkdownStreamingTailProvider text="hello" revealTailChars={1}>
        <MarkdownStreamingTail />
      </MarkdownStreamingTailProvider>,
    );

    const tail = container.querySelector('[data-markdown-pending-tail]');
    expect(tail?.textContent).toBe('hello');
    expect(tail?.querySelectorAll('.stream-token-reveal')).toHaveLength(1);
    expect(tail?.querySelector('.stream-token-reveal')?.textContent).toBe('o');

    rerender(
      <MarkdownStreamingTailProvider text="hello!" revealTailChars={1}>
        <MarkdownStreamingTail />
      </MarkdownStreamingTailProvider>,
    );

    expect(tail?.textContent).toBe('hello!');
    expect(tail?.querySelectorAll('.stream-token-reveal')).toHaveLength(1);
    expect(tail?.querySelector('.stream-token-reveal')?.textContent).toBe('!');
  });

  it('holds the newest character still while text flows, and lets it fade in once the text pauses', () => {
    vi.useFakeTimers();
    try {
      const tail = (text: string) => (
        <MarkdownStreamingTailProvider text={text} revealTailChars={1} inlineState={computeTailRemend('').endState}>
          <MarkdownStreamingTail />
        </MarkdownStreamingTailProvider>
      );
      const { container, rerender } = render(tail('h'));
      const newest = () => container.querySelector('.stream-token-reveal');
      for (const text of ['he', 'hel', 'hell', 'hello']) {
        act(() => { vi.advanceTimersByTime(16); });
        rerender(tail(text));
        expect(newest()?.textContent).toBe(text.at(-1));
        expect(newest()?.hasAttribute('data-flowing')).toBe(true);
      }
      act(() => { vi.advanceTimersByTime(100); });
      expect(newest()?.textContent).toBe('o');
      expect(newest()?.hasAttribute('data-flowing')).toBe(false);

      document.documentElement.dataset.reduceMotion = 'on';
      rerender(tail('hello!'));
      expect(newest()?.hasAttribute('data-flowing')).toBe(false);
    } finally {
      delete document.documentElement.dataset.reduceMotion;
      vi.useRealTimers();
    }
  });
});

describe('MarkdownStreamingTail with inline state', () => {
  it('renders strikethrough tail content without exposing tildes', () => {
    const remend = computeTailRemend('plain ');
    const { container } = render(
      <MarkdownStreamingTailProvider
        text="~~removed"
        inlineState={remend.endState}
        snapshotCarry=""
      >
        <MarkdownStreamingTail />
      </MarkdownStreamingTailProvider>,
    );

    expect(container.querySelector('del')?.textContent).toBe('removed');
    expect(container.textContent).not.toContain('~~');
  });
});
