import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { MAX_KEYBINDING_OVERRIDES, chordFromPress, isChord, isKeybindingOverrides, normalizeChordForPlatform, parseChord, type KeyPress } from '../src/index';

describe('parseChord', () => {
  test('reads modifiers in their order and the key', () => {
    assert.deepEqual(parseChord('Shift+Mod+T'), { modifiers: ['Shift', 'Mod'], key: 'T' });
    assert.deepEqual(parseChord('Ctrl+Tab'), { modifiers: ['Ctrl'], key: 'Tab' });
    assert.deepEqual(parseChord('Mod+['), { modifiers: ['Mod'], key: '[' });
    assert.deepEqual(parseChord('Mod+¥'), { modifiers: ['Mod'], key: '¥' });
  });

  test('takes + as a key', () => {
    assert.deepEqual(parseChord('Mod++'), { modifiers: ['Mod'], key: '+' });
    assert.deepEqual(parseChord('Shift+Mod++'), { modifiers: ['Shift', 'Mod'], key: '+' });
  });

  test('refuses what no chord writes', () => {
    for (const bad of ['', 'Mod+', 'Mod+Shift+T', 'Mod+Mod+K', 'Meta+K', 'Mod+k', 'Mod+KeyK', 'Mod+ ', 'Mod+Fn', 'Mod+\u0007', 1, null]) {
      assert.equal(isChord(bad), false, String(bad));
    }
  });
});

describe('isKeybindingOverrides', () => {
  test('takes command ids mapped to a chord or null', () => {
    assert.equal(isKeybindingOverrides({}), true);
    assert.equal(isKeybindingOverrides({ 'nav.map': 'Mod+E', 'pane.close': null, 'thread.new-temporary': 'Alt+Mod+N' }), true);
  });

  test('refuses another shape, a bad id or a bad chord', () => {
    assert.equal(isKeybindingOverrides([]), false);
    assert.equal(isKeybindingOverrides(null), false);
    assert.equal(isKeybindingOverrides({ 'nav.map': 'Mod+e' }), false);
    assert.equal(isKeybindingOverrides({ 'Nav.Map': 'Mod+E' }), false);
    assert.equal(isKeybindingOverrides({ 'nav.map': 3 }), false);
    const many = Object.fromEntries(Array.from({ length: MAX_KEYBINDING_OVERRIDES + 1 }, (_, i) => [`cmd.c${i}`, null]));
    assert.equal(isKeybindingOverrides(many), false);
  });
});

describe('presses shared by desktop main and renderer', () => {
  const press = (values: Partial<KeyPress>): KeyPress => ({
    code: '', key: '', altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, ...values,
  });

  test('uses the unmodified layout character before falling back to a US code', () => {
    const key = press({ code: 'KeyQ', key: 'å', altKey: true, metaKey: true });
    assert.equal(chordFromPress(key, { mac: true, layout: new Map([['KeyQ', 'a']]) }), 'Alt+Mod+A');
    assert.equal(chordFromPress(key, { mac: true }), 'Alt+Mod+Q');
    assert.equal(chordFromPress(press({ code: 'BracketRight', key: '[', metaKey: true }), { mac: true }), 'Mod+[');
    assert.equal(chordFromPress(press({ code: 'Slash', key: '?', shiftKey: true, metaKey: true }), { mac: true }), 'Shift+Mod+/');
  });

  test('keeps macOS Control distinct and normalizes it elsewhere', () => {
    const key = press({ code: 'Tab', key: 'Tab', ctrlKey: true });
    assert.equal(chordFromPress(key, { mac: true }), 'Ctrl+Tab');
    assert.equal(chordFromPress(key, { mac: false }), 'Mod+Tab');
    assert.equal(normalizeChordForPlatform('Ctrl+Shift+Tab', { mac: false }), 'Shift+Mod+Tab');
    assert.equal(normalizeChordForPlatform('Ctrl+Mod+N', { mac: true }), 'Ctrl+Mod+N');
  });

  test('ignores modifier presses and Windows-key chords off macOS', () => {
    assert.equal(chordFromPress(press({ code: 'MetaLeft', key: 'Meta', metaKey: true }), { mac: true }), null);
    assert.equal(chordFromPress(press({ code: 'KeyK', key: 'k', metaKey: true }), { mac: false }), null);
  });
});
