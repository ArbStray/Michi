import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DICTATION_CHORD_WINDOW_MS, DICTATION_SHORTCUT_EVENT, type DictationShortcutDetail } from 'michi-shared';
import { useDictationShortcut } from './useDictationShortcut';

const actions: string[] = [];
const hear = (event: Event) => actions.push((event as CustomEvent<DictationShortcutDetail>).detail.action);
function key(type: 'keydown' | 'keyup', code: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent(type, { code, bubbles: true, cancelable: true, ...options });
  document.body.dispatchEvent(event);
  return event;
}
const wait = (ms = DICTATION_CHORD_WINDOW_MS) => act(() => { vi.advanceTimersByTime(ms); });
beforeEach(() => { actions.length = 0; vi.useFakeTimers(); window.addEventListener(DICTATION_SHORTCUT_EVENT, hear); });
afterEach(() => {
  window.removeEventListener(DICTATION_SHORTCUT_EVENT, hear);
  delete document.documentElement.dataset.dictating;
  vi.useRealTimers();
});

const click = () => window.dispatchEvent(new Event('pointerdown'));

describe('dictation shortcut', () => {
  it('holds: the press starts at once, the release or a window blur stops', () => {
    renderHook(() => useDictationShortcut());
    key('keydown', 'AltRight', { altKey: true });
    expect(actions).toEqual(['start']);
    wait();
    key('keyup', 'AltRight');
    key('keydown', 'AltRight', { altKey: true });
    wait();
    window.dispatchEvent(new Event('blur'));
    key('keyup', 'AltRight');
    expect(actions).toEqual(['start', 'stop', 'start', 'stop']);
  });
  it('holds: a chord, a click or a release within the window cancels, later keys do not', () => {
    renderHook(() => useDictationShortcut());
    key('keydown', 'AltRight', { altKey: true });
    expect(key('keydown', 'Enter', { altKey: true }).defaultPrevented).toBe(false);
    key('keyup', 'Enter'); key('keyup', 'AltRight');
    key('keydown', 'AltRight', { altKey: true }); click(); key('keyup', 'AltRight');
    key('keydown', 'AltRight', { altKey: true }); wait(DICTATION_CHORD_WINDOW_MS - 1); key('keyup', 'AltRight');
    expect(actions).toEqual(['start', 'cancel', 'start', 'cancel', 'start', 'cancel']);
    actions.length = 0;
    key('keydown', 'AltRight', { altKey: true }); wait();
    key('keydown', 'KeyA', { altKey: true }); click(); key('keyup', 'KeyA'); key('keyup', 'AltRight');
    expect(actions).toEqual(['start', 'stop']);
  });
  it('consumes the combo and its repeats, stopping on either release', () => {
    renderHook(() => useDictationShortcut({ key: 'Meta+Shift+Period', mode: 'hold' }));
    expect(key('keydown', 'Period', { metaKey: true }).defaultPrevented).toBe(false);
    const chord = { metaKey: true, shiftKey: true };
    expect(key('keydown', 'Period', chord).defaultPrevented).toBe(true);
    expect(key('keydown', 'Period', { ...chord, repeat: true }).defaultPrevented).toBe(true);
    key('keyup', 'ShiftRight'); key('keyup', 'Period');
    key('keydown', 'Period', chord); key('keyup', 'Period');
    expect(actions).toEqual(['start', 'stop', 'start', 'stop']);
  });
  it('toggles a lone modifier on its release, not after a chord or a click, and a combo on each press', () => {
    const { rerender } = renderHook(({ binding }) => useDictationShortcut({ key: binding, mode: 'toggle' }), { initialProps: { binding: 'ControlLeft' } });
    key('keydown', 'ControlLeft', { ctrlKey: true });
    expect(actions).toEqual([]);
    key('keyup', 'ControlLeft');
    key('keydown', 'ControlLeft', { ctrlKey: true }); wait(1000); key('keyup', 'ControlLeft');
    key('keydown', 'ControlLeft', { ctrlKey: true }); key('keydown', 'KeyC', { ctrlKey: true }); key('keyup', 'KeyC'); key('keyup', 'ControlLeft');
    key('keydown', 'ControlLeft', { ctrlKey: true }); click(); key('keyup', 'ControlLeft');
    expect(actions).toEqual(['toggle', 'toggle']);
    rerender({ binding: 'Alt+KeyV' });
    for (let i = 0; i < 2; i++) { key('keydown', 'KeyV', { altKey: true }); key('keyup', 'KeyV'); }
    expect(actions).toEqual(['toggle', 'toggle', 'toggle', 'toggle']);
  });
  it('ignores IME and repeat presses and reserves Escape only while listening', () => {
    renderHook(() => useDictationShortcut());
    for (const options of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
      key('keydown', 'AltRight', options); wait(); key('keyup', 'AltRight');
    }
    expect(key('keydown', 'Escape').defaultPrevented).toBe(false);
    document.documentElement.dataset.dictating = 'on';
    expect(key('keydown', 'Escape').defaultPrevented).toBe(true);
    expect(actions).toEqual(['cancel']);
  });
});
