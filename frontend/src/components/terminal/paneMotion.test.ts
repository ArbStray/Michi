import { describe, expect, it } from 'vitest';
import { PANE_REVEAL_MS, paneEntrance } from './paneMotion';

describe('paneEntrance', () => {
  it('fades the content of a new pane in over 120ms on EASE.out, without moving it', () => {
    const { frames, duration, easing } = paneEntrance();
    expect(frames).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    expect(duration).toBe(120);
    expect(easing).toBe('cubic-bezier(0.23, 1, 0.32, 1)');
  });
});

describe('pane reveal', () => {
  it('scrolls the strip to a new pane over 220ms', () => {
    expect(PANE_REVEAL_MS).toBe(220);
  });
});
