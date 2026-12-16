import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboardLift } from './useKeyboardLift';

class FakeViewport extends EventTarget {
  height = 844;
  offsetTop = 0;
  scale = 1;
  keyboard(height: number) {
    this.height = 844 - height;
    this.dispatchEvent(new Event('resize'));
  }
}

let viewport: FakeViewport;

describe('useKeyboardLift', () => {
  beforeEach(() => {
    viewport = new FakeViewport();
    vi.stubGlobal('visualViewport', viewport);
    vi.stubGlobal('innerHeight', 844);
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone');
    document.documentElement.dataset.reduceMotion = 'on';
    localStorage.clear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete document.documentElement.dataset.reduceMotion;
  });

  it('predicts on focus, then follows the measured keyboard and form bar', () => {
    localStorage.setItem('michi:keyboardHeight', JSON.stringify({ width: window.innerWidth, height: 300 }));
    const { result, rerender } = renderHook(({ active }) => useKeyboardLift(active), { initialProps: { active: false } });
    act(() => result.current.liftForKeyboard());
    rerender({ active: true });
    expect(result.current.keyboard?.bottom).toBe(352);
    act(() => viewport.keyboard(336));
    expect(result.current.keyboard?.bottom).toBe(388);
    expect(result.current.keyboard?.maxHeight).toBe(444);
    expect(JSON.parse(localStorage.getItem('michi:keyboardHeight')!)).toEqual({ width: window.innerWidth, height: 336 });
    act(() => vi.advanceTimersByTime(1200));
    expect(result.current.keyboard?.bottom).toBe(388);
    act(() => viewport.keyboard(0));
    expect(result.current.keyboard).toBeNull();
  });

  it('drops the predicted lift when no on-screen keyboard appears', () => {
    localStorage.setItem('michi:keyboardHeight', JSON.stringify({ width: window.innerWidth, height: 300 }));
    const { result, rerender } = renderHook(({ active }) => useKeyboardLift(active), { initialProps: { active: false } });
    act(() => result.current.liftForKeyboard());
    rerender({ active: true });
    expect(result.current.keyboard?.bottom).toBe(352);
    act(() => vi.advanceTimersByTime(1200));
    expect(result.current.keyboard).toBeNull();
  });

  it('lowers on loss of focus even while the viewport still reports a keyboard', () => {
    const { result, rerender } = renderHook(({ active }) => useKeyboardLift(active), { initialProps: { active: true } });
    act(() => viewport.keyboard(336));
    expect(result.current.keyboard?.bottom).toBe(388);
    rerender({ active: false });
    expect(result.current.keyboard).toBeNull();
  });

  it('leaves non-iOS geometry immediate and does not predict a keyboard for it', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android');
    const { result } = renderHook(() => useKeyboardLift(true));
    act(() => result.current.liftForKeyboard());
    expect(result.current.keyboard).toBeNull();
    act(() => viewport.keyboard(300));
    expect(result.current.keyboard?.bottom).toBe(300);
  });

  it('does not predict a keyboard under pinch zoom and cancels a pending timer on unmount', () => {
    localStorage.setItem('michi:keyboardHeight', JSON.stringify({ width: window.innerWidth, height: 300 }));
    const { result, unmount } = renderHook(() => useKeyboardLift(true));
    viewport.scale = 2;
    act(() => result.current.liftForKeyboard());
    expect(result.current.keyboard).toBeNull();
    viewport.scale = 1;
    act(() => result.current.liftForKeyboard());
    expect(result.current.keyboard?.bottom).toBe(352);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
