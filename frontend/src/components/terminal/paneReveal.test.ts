import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scrollStripTo } from './paneReveal';

let frame: FrameRequestCallback | undefined;
beforeEach(() => {
  frame = undefined;
  vi.stubGlobal('requestAnimationFrame', vi.fn(callback => { frame = callback; return 1; }));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

function setup(target = 1100) {
  const strip = document.createElement('div');
  strip.scrollLeft = 100;
  let progress = 0;
  const clock = Object.assign(new EventTarget(), {
    effect: { getComputedTiming: () => ({ progress }) },
    cancel: vi.fn(() => { clock.dispatchEvent(new Event('cancel')); }),
  });
  strip.animate = vi.fn(() => clock as unknown as Animation);
  const mirror = vi.fn();
  const ended = vi.fn();
  const stop = scrollStripTo(strip, target, 220, mirror, ended);
  return { strip, clock, mirror, ended, stop, step: (value: number) => { progress = value; frame?.(0); } };
}

describe('scrollStripTo', () => {
  it('runs a clock of its own on the pane curve and writes each offset to the strip and the captions', () => {
    const { strip, clock, mirror, ended, step } = setup();
    expect(strip.animate).toHaveBeenCalledWith([], { duration: 220, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' });
    expect(strip.scrollLeft).toBe(100);
    step(0.5);
    expect(strip.scrollLeft).toBe(600);
    expect(mirror).toHaveBeenLastCalledWith(600);
    expect(ended).not.toHaveBeenCalled();
    clock.dispatchEvent(new Event('finish'));
    expect(strip.scrollLeft).toBe(1100);
    expect(mirror).toHaveBeenLastCalledWith(1100);
    expect(ended).toHaveBeenCalledOnce();
    // Finished, a late frame writes nothing more.
    step(0.2);
    expect(strip.scrollLeft).toBe(1100);
  });

  it('stays where it is when stopped, and the next scroll starts from there', () => {
    const { strip, clock, ended, stop, step } = setup();
    step(0.4);
    stop();
    expect(clock.cancel).toHaveBeenCalledOnce();
    expect(ended).toHaveBeenCalledOnce();
    step(0.8);
    expect(strip.scrollLeft).toBe(500);
    scrollStripTo(strip, 1500, 220, vi.fn());
    step(0.5);
    expect(strip.scrollLeft).toBe(1000);
  });

  it.each(['pointerdown', 'wheel', 'touchstart'])('leaves the strip to the user on %s', (type) => {
    const { strip, ended, step } = setup();
    step(0.3);
    strip.dispatchEvent(new Event(type));
    step(0.9);
    expect(strip.scrollLeft).toBe(400);
    expect(ended).toHaveBeenCalledOnce();
  });

  it('starts no clock for a strip already there, and lands at once where nothing can animate', () => {
    const there = setup(100);
    expect(there.strip.animate).not.toHaveBeenCalled();
    expect(there.mirror).toHaveBeenCalledWith(100);
    expect(there.ended).toHaveBeenCalledOnce();

    const strip = document.createElement('div');
    strip.animate = undefined as unknown as HTMLElement['animate'];
    strip.scrollTo = vi.fn((options: ScrollToOptions) => { strip.scrollLeft = options.left ?? 0; }) as unknown as typeof strip.scrollTo;
    const mirror = vi.fn();
    scrollStripTo(strip, 300, 220, mirror);
    expect(strip.scrollTo).toHaveBeenCalledWith({ left: 300, behavior: 'instant' });
    expect(mirror).toHaveBeenCalledWith(300);
  });
});
