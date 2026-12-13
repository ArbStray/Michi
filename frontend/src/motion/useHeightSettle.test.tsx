import { useRef } from 'react';
import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DUR, EASE, cssBezier } from './tokens';
import { useHeightSettle } from './useHeightSettle';

// The height twin of useWidthSettle: a WAAPI tween from the height on screen
// to the one the new content takes, fractional measures, and a cleanup only
// the settle in charge may run. e2e/specs/needs-you-head-swap.spec.ts records
// the frames on the real card.

let observed: ((entries: ResizeObserverEntry[]) => void) | null = null;
let measured = 100;
const animations: Array<{ keyframes: Keyframe[]; options: KeyframeAnimationOptions; animation: Animation }> = [];
const reduce = vi.hoisted(() => ({ on: false }));
vi.mock('../hooks/useReducedMotion', () => ({ prefersReducedMotion: () => reduce.on }));

function Card({ k }: { k: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useHeightSettle(ref, k);
  return <div ref={ref} data-testid="card">{k}</div>;
}

beforeEach(() => {
  reduce.on = false;
  animations.length = 0;
  measured = 100;
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: (entries: ResizeObserverEntry[]) => void) { observed = callback; }
    observe() {}
    disconnect() {}
  });
  Element.prototype.getBoundingClientRect = () => ({ height: measured, width: 0, top: 0, left: 0, right: 0, bottom: measured, x: 0, y: 0, toJSON: () => ({}) });
  Element.prototype.animate = function (keyframes, options) {
    const animation = { cancel: vi.fn(), onfinish: null, oncancel: null } as unknown as Animation;
    animations.push({ keyframes: keyframes as Keyframe[], options: options as KeyframeAnimationOptions, animation });
    return animation;
  };
});
afterEach(() => { vi.unstubAllGlobals(); });

const shown = (height: number) => observed!([{ borderBoxSize: [{ blockSize: height, inlineSize: 0 }] } as unknown as ResizeObserverEntry]);

describe('useHeightSettle', () => {
  it('tweens from the height on screen to the new content’s, with its fraction, over the layout move token', () => {
    const { rerender, getByTestId } = render(<Card k="a" />);
    shown(120.5);
    measured = 64.25;
    rerender(<Card k="b" />);
    expect(animations).toHaveLength(1);
    expect(animations[0].keyframes).toEqual([{ height: '120.5px' }, { height: '64.25px' }]);
    expect(animations[0].options).toEqual({ duration: DUR.move * 1000, easing: cssBezier(EASE.drawer) });
    expect(getByTestId('card').hasAttribute('data-height-settling')).toBe(true);
    (animations[0].animation.onfinish as unknown as () => void)();
    expect(getByTestId('card').hasAttribute('data-height-settling')).toBe(false);
  });

  it('starts nothing for the same key, a card not shown yet, or an unchanged height', () => {
    const { rerender } = render(<Card k="a" />);
    rerender(<Card k="a" />);
    measured = 50;
    rerender(<Card k="b" />);
    expect(animations, 'not shown yet (no size observed)').toHaveLength(0);
    shown(50);
    rerender(<Card k="c" />);
    expect(animations, 'the same height').toHaveLength(0);
  });

  it('lets only the settle in charge clear the clip: a cancelled one’s late event changes nothing', () => {
    const { rerender, getByTestId } = render(<Card k="a" />);
    shown(100);
    measured = 60;
    rerender(<Card k="b" />);
    shown(80);
    measured = 140;
    rerender(<Card k="c" />);
    expect(animations).toHaveLength(2);
    expect(animations[0].animation.cancel).toHaveBeenCalled();
    expect(animations[1].keyframes[0]).toEqual({ height: '80px' });
    // The first one's cancel event arrives a task later.
    (animations[0].animation.oncancel as unknown as () => void)();
    expect(getByTestId('card').hasAttribute('data-height-settling')).toBe(true);
    (animations[1].animation.onfinish as unknown as () => void)();
    expect(getByTestId('card').hasAttribute('data-height-settling')).toBe(false);
  });

  it('changes the height at once under reduced motion', () => {
    reduce.on = true;
    const { rerender, getByTestId } = render(<Card k="a" />);
    shown(100);
    measured = 60;
    rerender(<Card k="b" />);
    expect(animations).toHaveLength(0);
    expect(getByTestId('card').hasAttribute('data-height-settling')).toBe(false);
  });
});
