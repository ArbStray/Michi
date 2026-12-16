import { animate } from 'motion/react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { KEYBOARD_MOVE } from '../motion/tokens';
import { KEYBOARD_UP_PX, keyboardHeightOf, keyboardInsetOf, useKeyboardFit, visibleHeightOf, type KeyboardFit } from './useKeyboardInset';
import { prefersReducedMotion } from './useReducedMotion';

const HEIGHT_KEY = 'michi:keyboardHeight';
/** A hardware keyboard can focus the field without opening an on-screen keyboard. */
const EXPECT_MS = 1200;

export function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

function rememberedHeight(): number {
  try {
    const saved = JSON.parse(localStorage.getItem(HEIGHT_KEY) ?? 'null') as { width?: number; height?: number } | null;
    if (saved?.width === window.innerWidth && typeof saved.height === 'number'
      && Number.isFinite(saved.height) && saved.height >= KEYBOARD_UP_PX) return saved.height;
  } catch {
    // Storage can be unavailable; use the first-open estimate.
  }
  return Math.round(window.screen.height * 0.42);
}

/**
 * Uses the same measured fit as sheets and other keyboard surfaces. A phone
 * composer whose focus avoids iOS's pan needs to start rising before Safari
 * reports the viewport change, so its tap can predict the last keyboard height.
 * Transcript clearance follows the returned fit through onKeyboardLift.
 */
export function useKeyboardLift(active: boolean): { keyboard: KeyboardFit | null; liftForKeyboard: () => void } {
  const measured = useKeyboardFit(active);
  const [expected, setExpected] = useState<KeyboardFit | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    if (!active || measured) {
      clearTimeout(timer.current);
      setExpected(null);
    }
    const viewport = window.visualViewport;
    if (!active || !measured || !viewport || !isIOS() || Math.abs(viewport.scale - 1) > 0.01) return;
    const height = keyboardHeightOf(viewport);
    if (height < KEYBOARD_UP_PX) return;
    try {
      localStorage.setItem(HEIGHT_KEY, JSON.stringify({ width: window.innerWidth, height }));
    } catch {
      // The next tap can still use the first-open estimate.
    }
  }, [active, measured]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const liftForKeyboard = useCallback(() => {
    const viewport = window.visualViewport;
    if (!isIOS() || !viewport || Math.abs(viewport.scale - 1) > 0.01) return;
    // Keep the form-bar allowance in useKeyboardInset's geometry, including
    // before the first actual viewport report.
    const predicted = {
      height: window.innerHeight - rememberedHeight(),
      offsetTop: viewport.offsetTop,
      scale: 1,
    } as VisualViewport;
    setExpected({ bottom: keyboardInsetOf(predicted), maxHeight: visibleHeightOf(predicted) - 12 });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setExpected(null), EXPECT_MS);
  }, []);

  const target = active ? measured ?? expected : null;
  const bottom = target?.bottom ?? 0;
  const maxHeight = target?.maxHeight ?? 0;
  const [keyboard, setKeyboard] = useState<KeyboardFit | null>(null);
  const current = useRef(0);
  useLayoutEffect(() => {
    const write = (px: number) => {
      current.current = px;
      setKeyboard(px > 0 ? { bottom: px, maxHeight } : null);
    };
    if (current.current === bottom || !isIOS() || prefersReducedMotion()) {
      write(bottom);
      return;
    }
    const motion = animate(current.current, bottom, {
      duration: KEYBOARD_MOVE.duration,
      ease: KEYBOARD_MOVE.ease,
      onUpdate: write,
    });
    return () => motion.stop();
  }, [bottom, maxHeight]);
  return { keyboard, liftForKeyboard };
}
