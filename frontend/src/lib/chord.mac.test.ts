import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('./platform', async (original) => ({ ...await original<typeof import('./platform')>(), IS_MAC: true }));
import { chordFromEvent, chordParts, formatChord, normalizeChord, setKeyboardLayoutForTest } from './chord';

type Press = Partial<Pick<KeyboardEvent, 'code' | 'key' | 'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'isComposing' | 'keyCode'>>;
const press = (event: Press) => chordFromEvent({ code: '', key: '', altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, isComposing: false, keyCode: 0, ...event } as KeyboardEvent);

afterEach(() => setKeyboardLayoutForTest(null));

describe('chordFromEvent on a Mac', () => {
  it('writes ⌘ as Mod and ⌃ as Ctrl, modifiers in order', () => {
    expect(press({ code: 'KeyK', key: 'k', metaKey: true })).toBe('Mod+K');
    expect(press({ code: 'KeyT', key: 'T', metaKey: true, shiftKey: true })).toBe('Shift+Mod+T');
    expect(press({ code: 'Tab', key: 'Tab', ctrlKey: true, shiftKey: true })).toBe('Ctrl+Shift+Tab');
    expect(press({ code: 'Backquote', key: '`', ctrlKey: true })).toBe('Ctrl+`');
  });

  it('names the key ⌥ changed by its unmodified character', () => {
    expect(press({ code: 'KeyU', key: '¨', metaKey: true, altKey: true })).toBe('Alt+Mod+U');
    expect(press({ code: 'Slash', key: '?', metaKey: true, shiftKey: true })).toBe('Shift+Mod+/');
  });

  it('reads the layout: the key printed [ on a JIS keyboard is [', () => {
    setKeyboardLayoutForTest(new Map([['BracketRight', '['], ['BracketLeft', '@']]));
    expect(press({ code: 'BracketRight', key: '[', metaKey: true })).toBe('Mod+[');
    expect(press({ code: 'BracketLeft', key: '@', metaKey: true })).toBe('Mod+@');
  });

  it('ignores a modifier alone and a key an input method is composing', () => {
    expect(press({ code: 'MetaLeft', key: 'Meta', metaKey: true })).toBeNull();
    expect(press({ code: 'KeyK', key: 'k', metaKey: true, isComposing: true })).toBeNull();
    expect(press({ code: 'KeyK', key: 'Process', keyCode: 229, metaKey: true })).toBeNull();
  });
});

describe('chord display on a Mac', () => {
  it('writes key caps in ⌃⌥⇧⌘ order, as kbd() does', () => {
    expect(chordParts('Shift+Mod+Enter')).toEqual(['⇧', '⌘', '↵']);
    expect(formatChord('Ctrl+Shift+Tab')).toBe('⌃⇧Tab');
    expect(formatChord('Alt+Mod+U')).toBe('⌥⌘U');
  });

  it('keeps ⌃ apart from ⌘', () => {
    expect(normalizeChord('Ctrl+Mod+K')).toBe('Ctrl+Mod+K');
    expect(normalizeChord('Mod+k')).toBeNull();
  });
});
