import { describe, expect, it, vi } from 'vitest';
vi.mock('./platform', async (original) => ({ ...await original<typeof import('./platform')>(), IS_MAC: false }));
import { chordFromEvent, formatChord, normalizeChord } from './chord';

type Press = Partial<Pick<KeyboardEvent, 'code' | 'key' | 'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'isComposing' | 'keyCode'>>;
const press = (event: Press) => chordFromEvent({ code: '', key: '', altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, isComposing: false, keyCode: 0, ...event } as KeyboardEvent);

describe('chords off a Mac', () => {
  it('writes Ctrl as Mod, so a Mac chord fits', () => {
    expect(press({ code: 'KeyK', key: 'k', ctrlKey: true })).toBe('Mod+K');
    expect(press({ code: 'Tab', key: 'Tab', ctrlKey: true })).toBe('Mod+Tab');
    expect(normalizeChord('Ctrl+Tab')).toBe('Mod+Tab');
    expect(normalizeChord('Ctrl+Mod+K')).toBe('Mod+K');
  });

  it('leaves Windows-key chords to the system', () => {
    expect(press({ code: 'KeyK', key: 'k', metaKey: true })).toBeNull();
  });

  it('writes words joined by +, as kbd() does', () => {
    expect(formatChord('Shift+Mod+T')).toBe('Ctrl+Shift+T');
    expect(formatChord('Ctrl+`')).toBe('Ctrl+`');
    expect(formatChord('Mod+Enter')).toBe('Ctrl+Enter');
  });
});
