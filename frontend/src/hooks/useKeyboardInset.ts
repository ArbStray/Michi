import { useEffect, useState } from 'react';
import { lastInputWasTouch } from '../lib/inputModality';

/** Above this height the on-screen keyboard is up. */
export const KEYBOARD_UP_PX = 120;

/**
 * The bottom of the layout viewport the user cannot see: what the visual
 * viewport leaves out, plus the iPhone's form bar while the keyboard is up.
 * Positional readers use it as is, zoomed or not: under a pinch zoom it puts
 * a bottom-fixed element at the visible bottom edge. It is not a keyboard
 * reading: once iOS pans the page to the field, it shrinks while the keyboard
 * stays up.
 */
export function keyboardInsetOf(viewport: VisualViewport): number {
  return Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop + formBarOf(viewport)));
}

/** How tall the visual viewport is above the iPhone's form bar; readers that fit a surface to the visible area use it for the height. */
export function visibleHeightOf(viewport: VisualViewport): number {
  return Math.max(0, Math.round(viewport.height - formBarOf(viewport)));
}

/**
 * iOS 26's floating ^ ∨ ✓ bar over an iPhone's keyboard. Safari draws it over
 * the bottom of the visual viewport instead of leaving it out, so a surface on
 * the visual viewport's bottom edge sits under it. The owner's iPhone kept the
 * pane composer's send row clear with this much more (mocks/composer-keyboard-bar,
 * 2026-12-02). An iPad's shortcut bar is part of its keyboard.
 */
export const FORM_BAR_PX = 52;

function formBarOf(viewport: VisualViewport): number {
  const iPhone = typeof navigator !== 'undefined' && /iPhone|iPod/.test(navigator.userAgent);
  return iPhone && Math.abs(viewport.scale - 1) <= 0.01 && keyboardHeightOf(viewport) >= KEYBOARD_UP_PX ? FORM_BAR_PX : 0;
}

/**
 * How much shorter than the layout viewport an on-screen keyboard leaves the
 * visual viewport, wherever that is panned. iOS pans it to reveal the field,
 * on focus and again when typing moves the caret into view; neither lowers
 * the keyboard. Yes/no keyboard readers (onScreenKeyboardUp,
 * useKeyboardDismiss) use this and also check the scale.
 */
export function keyboardHeightOf(viewport: VisualViewport): number {
  return Math.max(0, Math.round(window.innerHeight - viewport.height));
}

/** Whether an on-screen keyboard is up now. Pinch zoom shrinks the visual viewport too; that is not a keyboard. */
export function onScreenKeyboardUp(): boolean {
  const viewport = typeof window !== 'undefined' ? window.visualViewport : null;
  return !!viewport && Math.abs(viewport.scale - 1) <= 0.01 && keyboardHeightOf(viewport) >= KEYBOARD_UP_PX;
}

/** Whether `el` takes typing, so the on-screen keyboard comes up for it. */
export function isTextEntry(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable || el instanceof HTMLTextAreaElement) return true;
  return el instanceof HTMLInputElement && !['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit'].includes(el.type);
}

/**
 * The focused field a finger's press beside it leaves focused, so the
 * on-screen keyboard up for it stays up. Focus decides, not a viewport
 * reading: the keyboard is up while a field has focus under a finger (Done
 * and useKeyboardDismiss take focus away as it goes down), and the reading
 * the model chip took instead let an iPhone's keyboard go down.
 */
export function touchTypingField(): HTMLElement | null {
  const el = typeof document !== 'undefined' ? document.activeElement : null;
  return lastInputWasTouch() && isTextEntry(el) ? el : null;
}

/**
 * How much of the layout viewport's bottom an on-screen keyboard covers, in
 * CSS px. Mobile Safari does not resize the layout viewport for the keyboard,
 * so a bottom-fixed element needs this offset to stay above it. 0 when inactive
 * or when visualViewport is unavailable.
 */
export function useKeyboardInset(active: boolean): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const viewport = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!active || !viewport) {
      setInset(0);
      return;
    }
    const measure = () => setInset(keyboardInsetOf(viewport));
    measure();
    viewport.addEventListener('resize', measure);
    viewport.addEventListener('scroll', measure);
    return () => {
      viewport.removeEventListener('resize', measure);
      viewport.removeEventListener('scroll', measure);
    };
  }, [active]);
  return inset;
}

/** Where a bottom-fixed panel sits above the on-screen keyboard: its bottom offset and the most it may grow. */
export interface KeyboardFit { bottom: number; maxHeight: number }

/**
 * The part of the layout viewport the visual viewport doesn't show at the
 * bottom: the on-screen keyboard on iOS, which overlays fixed elements instead
 * of resizing the page. Null while nothing covers the bottom edge.
 */
export function useKeyboardFit(active: boolean): KeyboardFit | null {
  const [fit, setFit] = useState<KeyboardFit | null>(null);
  useEffect(() => {
    const viewport = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!active || !viewport) {
      setFit(null);
      return;
    }
    const update = () => {
      const bottom = keyboardInsetOf(viewport);
      const next = bottom > 0 ? { bottom, maxHeight: visibleHeightOf(viewport) - 12 } : null;
      setFit((previous) => (previous?.bottom === next?.bottom && previous?.maxHeight === next?.maxHeight ? previous : next));
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, [active]);
  return fit;
}
