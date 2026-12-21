import { describe, expect, it, vi } from 'vitest';
vi.mock('../lib/platform', async (original) => ({ ...await original<typeof import('../lib/platform')>(), IS_MAC: true }));
import { isChord } from 'michi-shared';
import { KEYMAP_COMMANDS, assignChord, browserOwns, reservedChord, resolveKeymap, textFieldOwns } from './keymap';

describe('the default keymap', () => {
  it('gives every key to one command', () => {
    const defaults = KEYMAP_COMMANDS.flatMap((command) => (command.default ? [command.default] : []));
    expect(defaults.every(isChord)).toBe(true);
    expect(new Set(defaults).size).toBe(defaults.length);
    const keymap = resolveKeymap({});
    for (const command of KEYMAP_COMMANDS) {
      if (command.default) expect(keymap.commandOf(command.default)).toBe(command.id);
    }
  });

  it('records no default a user could not record', () => {
    for (const command of KEYMAP_COMMANDS) {
      if (command.default) expect(reservedChord(command.default, command.id), command.id).toBeNull();
    }
  });
});

describe('resolveKeymap', () => {
  it('puts the user’s changes over the defaults', () => {
    const keymap = resolveKeymap({ 'nav.map': 'Mod+G', 'pane.close': null });
    expect(keymap.chordOf('nav.map')).toBe('Mod+G');
    expect(keymap.commandOf('Mod+M')).toBeNull();
    expect(keymap.chordOf('pane.close')).toBeNull();
    expect(keymap.changed('nav.map')).toBe(true);
    expect(keymap.changedCount).toBe(2);
  });

  it('keeps the user’s key when a default asks for it', () => {
    const keymap = resolveKeymap({ 'nav.spaces': 'Mod+M' });
    expect(keymap.commandOf('Mod+M')).toBe('nav.spaces');
    expect(keymap.chordOf('nav.map')).toBeNull();
  });

  it('ignores ids it does not know and chords it cannot read', () => {
    const keymap = resolveKeymap({ 'nav.future': 'Mod+G', 'nav.map': 'Mod+m' });
    expect(keymap.chordOf('nav.map')).toBe('Mod+M');
    expect(keymap.changedCount).toBe(0);
  });
});

describe('assignChord', () => {
  it('takes the key from the command that had it (Replace)', () => {
    const { overrides, replaced } = assignChord({}, 'nav.workspaces', 'Mod+K');
    expect(replaced).toBe('palette.toggle');
    expect(overrides).toEqual({ 'nav.workspaces': 'Mod+K', 'palette.toggle': null });
  });

  it('drops the change when a command gets its default back', () => {
    const moved = assignChord({}, 'nav.map', 'Mod+G').overrides;
    expect(assignChord(moved, 'nav.map', 'Mod+M').overrides).toEqual({});
  });

  it('leaves no change behind for a command without a default that loses its key', () => {
    const given = assignChord({}, 'nav.spaces', 'Mod+G').overrides;
    const { overrides, replaced } = assignChord(given, 'nav.scheduled', 'Mod+G');
    expect(replaced).toBe('nav.spaces');
    expect(overrides).toEqual({ 'nav.scheduled': 'Mod+G' });
  });

  it('keeps ids another window knows', () => {
    expect(assignChord({ 'nav.future': 'Mod+G' }, 'nav.map', null).overrides).toEqual({ 'nav.future': 'Mod+G', 'nav.map': null });
  });
});

describe('which keys a user may record', () => {
  it.each([
    ['Mod+Q', 'Quit'], ['Mod+C', 'Copy'], ['Ctrl+Space', 'Switch input sources'], ['K', 'Hold ⌘ or ⌃ with the key'],
    ['Shift+K', 'Hold ⌘ or ⌃ with the key'], ['Mod+I', 'Text fields use it'], ['Ctrl+K', 'Text fields use it'], ['Mod+ArrowLeft', 'Text fields use it'],
  ])('refuses %s: %s', (chord, reason) => {
    expect(reservedChord(chord)).toBe(reason);
  });

  it('takes ⌘B back for the sidebar, its default, and for nothing else', () => {
    expect(reservedChord('Mod+B', 'sidebar.toggle')).toBeNull();
    expect(reservedChord('Mod+B', 'nav.map')).toBe('Text fields use it');
  });

  it('knows which keys text fields and browser tabs keep', () => {
    expect(textFieldOwns('Mod+B')).toBe(true);
    expect(textFieldOwns('Mod+M')).toBe(false);
    expect(textFieldOwns('Shift+Mod+A')).toBe(false);
    expect(textFieldOwns('Shift+Mod+Z')).toBe(true);
    expect(textFieldOwns('Ctrl+`')).toBe(false);
    expect(browserOwns('Mod+T')).toBe(true);
    expect(browserOwns('Mod+M')).toBe(false);
  });
});
