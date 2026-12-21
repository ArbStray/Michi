import { render } from '@testing-library/react';
import { BOT_COLORS, BOT_SHAPES } from 'michi-shared';
import { describe, expect, it } from 'vitest';
import { BotAvatar } from './BotAvatar';

const mark = (container: HTMLElement) => container.querySelector('.bot-avatar__mark')!;

describe('BotAvatar', () => {
  it('marks every shape in every color for its stylesheet', () => {
    for (const shape of BOT_SHAPES.filter((s) => s !== 'michi')) {
      for (const color of BOT_COLORS) {
        const { container, unmount } = render(<BotAvatar shape={shape} color={color} />);
        expect(mark(container).getAttribute('data-shape')).toBe(shape);
        expect(mark(container).getAttribute('data-color')).toBe(color);
        expect(container.querySelector('[data-companion-glyph]')).toBeNull();
        unmount();
      }
    }
  });

  it('draws the built-in Bot as Michi’s glyph, with no identity color', () => {
    const { container } = render(<BotAvatar shape="michi" color={null} />);
    expect(mark(container).getAttribute('data-shape')).toBe('michi');
    expect(mark(container).hasAttribute('data-color')).toBe(false);
    expect(container.querySelector('[data-companion-glyph]')).not.toBeNull();
  });

  it('has three sizes, md by default', () => {
    const { container, rerender } = render(<BotAvatar shape="circle" color="c5" />);
    const root = container.querySelector('.bot-avatar')!;
    expect(root.getAttribute('data-size')).toBe('md');
    rerender(<BotAvatar shape="circle" color="c5" size="sm" />);
    expect(root.getAttribute('data-size')).toBe('sm');
    rerender(<BotAvatar shape="circle" color="c5" size="lg" />);
    expect(root.getAttribute('data-size')).toBe('lg');
  });

  it('shows no state at rest', () => {
    const { container } = render(<BotAvatar shape="hex" color="c1" />);
    expect(container.querySelector('.bot-avatar__ring')).toBeNull();
    expect(container.querySelector('.bot-avatar__count')).toBeNull();
    expect(container.querySelector('.bot-avatar__unread')).toBeNull();
  });

  it('shows the running ring, the waiting count and the unread dot together', () => {
    const { container } = render(<BotAvatar shape="hex" color="c1" running pendingCount={2} unread />);
    expect(container.querySelector('.bot-avatar')!.hasAttribute('data-running')).toBe(true);
    expect(container.querySelector('.bot-avatar__ring')).not.toBeNull();
    expect(container.querySelector('.bot-avatar__count')!.textContent).toBe('2');
    expect(container.querySelector('.bot-avatar__unread [data-unread="self"]')).not.toBeNull();
  });

  it('caps the waiting count at 9+ and shows none at 0', () => {
    const { container, rerender } = render(<BotAvatar shape="hex" color="c1" pendingCount={12} />);
    expect(container.querySelector('.bot-avatar__count')!.textContent).toBe('9+');
    rerender(<BotAvatar shape="hex" color="c1" pendingCount={0} />);
    expect(container.querySelector('.bot-avatar__count')).toBeNull();
  });

  it('is decoration beside a name, and an image where a label names it', () => {
    const { container, rerender } = render(<BotAvatar shape="square" color="c4" />);
    const root = container.querySelector('.bot-avatar')!;
    expect(root.getAttribute('aria-hidden')).toBe('true');
    rerender(<BotAvatar shape="square" color="c4" label="Writer" />);
    expect(root.getAttribute('role')).toBe('img');
    expect(root.getAttribute('aria-label')).toBe('Writer');
    expect(root.hasAttribute('aria-hidden')).toBe(false);
  });
});
