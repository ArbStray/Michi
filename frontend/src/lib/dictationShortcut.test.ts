import { describe, expect, it, vi } from 'vitest';
vi.mock('./platform', async (original) => ({ ...await original<typeof import('./platform')>(), IS_MAC: true }));
import { dictationShortcutTip, formatDictationShortcut, parseDictationShortcut } from './dictationShortcut';

describe('dictation shortcut codes', () => {
  it('preserves the side of a modifier and formats a physical chord', () => {
    expect(formatDictationShortcut('AltRight')).toBe('Right ⌥');
    expect(formatDictationShortcut('ControlLeft')).toBe('Left ⌃');
    expect(formatDictationShortcut('Meta+Shift+Period')).toBe('⌘⇧.');
    expect(parseDictationShortcut('Meta+Shift+Period')?.mods).toEqual(['Meta', 'Shift']);
    expect(parseDictationShortcut('ControlLeft')?.modifier).toBe('Ctrl');
  });
  it.each(['KeyV', 'Ctrl+Ctrl+KeyV', 'Control+KeyV', 'Ctrl+AltRight', 'Shift+'])('rejects %s', key => {
    expect(parseDictationShortcut(key)).toBeNull();
  });
  it('names the mode in the mic tip: hold for push-to-talk, the bare key for toggle', () => {
    expect(dictationShortcutTip(undefined)).toBe('hold Right ⌥');
    expect(dictationShortcutTip({ key: 'Meta+Shift+Period', mode: 'toggle' })).toBe('⌘⇧.');
  });
});
