import assert from 'node:assert/strict';
import test from 'node:test';
import { forwardedShellChord, frameShellChord, isClosePaneShortcut } from '../electron/dist/paneShortcuts.js';
import * as shortcuts from '../electron/dist/paneShortcuts.js';

function input(overrides = {}) {
  return {
    type: 'keyDown',
    key: 'w',
    meta: false,
    control: false,
    shift: false,
    alt: false,
    ...overrides,
  };
}

test('matches the platform close-pane accelerator', () => {
  assert.equal(isClosePaneShortcut(input({ meta: true }), 'darwin'), true);
  assert.equal(isClosePaneShortcut(input({ control: true }), 'linux'), true);
  assert.equal(isClosePaneShortcut(input({ control: true }), 'win32'), true);
});

test('does not steal close-window or alternate modified shortcuts', () => {
  assert.equal(isClosePaneShortcut(input({ meta: true, shift: true }), 'darwin'), false);
  assert.equal(isClosePaneShortcut(input({ meta: true, alt: true }), 'darwin'), false);
  assert.equal(isClosePaneShortcut(input({ meta: true, control: true }), 'darwin'), false);
});

test('ignores key-up and non-W input', () => {
  assert.equal(isClosePaneShortcut(input({ type: 'keyUp', meta: true }), 'darwin'), false);
  assert.equal(isClosePaneShortcut(input({ key: 'q', meta: true }), 'darwin'), false);
});

// Chords a focused Browser pane hands back to the shell, by platform. Every
// other chord, ⌘K and ⌘[ ⌘] included, stays the page's.
const FORWARDED = [
  { name: 'next pane', input: { key: 'Tab', control: true }, platforms: ['darwin', 'linux', 'win32'] },
  { name: 'previous pane', input: { key: 'Tab', control: true, shift: true }, platforms: ['darwin', 'linux', 'win32'] },
  { name: 'new pane', input: { key: 't', meta: true }, platforms: ['darwin'] },
  { name: 'new pane', input: { key: 't', control: true }, platforms: ['linux', 'win32'] },
  { name: 'new thread', input: { key: 'n', meta: true }, platforms: ['darwin'] },
  { name: 'new thread', input: { key: 'n', control: true }, platforms: ['linux', 'win32'] },
  { name: 'assistant', input: { key: 'j', meta: true }, platforms: ['darwin'] },
  { name: 'assistant', input: { key: 'j', control: true }, platforms: ['linux', 'win32'] },
  { name: 'settings', input: { key: ',', meta: true }, platforms: ['darwin'] },
  { name: 'settings', input: { key: ',', control: true }, platforms: ['linux', 'win32'] },
];
const KEPT_BY_THE_PAGE = [
  { name: 'page palette', input: { key: 'k', meta: true }, platform: 'darwin' },
  { name: 'page back', input: { key: '[', meta: true }, platform: 'darwin' },
  { name: 'page forward', input: { key: ']', control: true }, platform: 'linux' },
  { name: 'macOS transpose', input: { key: 't', control: true }, platform: 'darwin' },
  { name: 'Ctrl+Cmd chord', input: { key: 'j', meta: true, control: true }, platform: 'darwin' },
  { name: 'Shift variant', input: { key: 't', meta: true, shift: true }, platform: 'darwin' },
  { name: 'new window', input: { key: 'N', meta: true, shift: true }, platform: 'darwin' },
  { name: 'Option variant', input: { key: 'j', control: true, alt: true }, platform: 'linux' },
  { name: 'close pane (its own event)', input: { key: 'w', meta: true }, platform: 'darwin' },
  { name: 'bare Tab', input: { key: 'Tab' }, platform: 'linux' },
];

test('forwards the shell chords a browser pane must not swallow', () => {
  for (const row of FORWARDED) {
    for (const platform of row.platforms) {
      const chord = input(row.input);
      assert.deepEqual(forwardedShellChord(chord, platform), { key: chord.key, meta: chord.meta, control: chord.control, shift: chord.shift, alt: chord.alt }, `${row.name} on ${platform}`);
    }
  }
});

test('leaves every other chord, and key-up, to the page', () => {
  for (const row of KEPT_BY_THE_PAGE) assert.equal(forwardedShellChord(input(row.input), row.platform), null, row.name);
  assert.equal(forwardedShellChord(input({ type: 'keyUp', key: 'j', meta: true }), 'darwin'), null);
});

test('passes on ⌘J, ⇧⌘J, ⌘K and ⌘, from an iframe of the window, and nothing else', () => {
  const passed = [
    { input: { key: 'j', meta: true }, platform: 'darwin' },
    { input: { key: 'J', meta: true, shift: true }, platform: 'darwin' },
    { input: { key: 'k', meta: true }, platform: 'darwin' },
    { input: { key: ',', meta: true }, platform: 'darwin' },
    { input: { key: 'k', control: true }, platform: 'linux' },
  ];
  for (const row of passed) {
    const chord = input(row.input);
    assert.deepEqual(frameShellChord(chord, row.platform), { key: chord.key, meta: chord.meta, control: chord.control, shift: chord.shift, alt: chord.alt }, `${chord.key} on ${row.platform}`);
  }
  const kept = [
    { input: { key: 'k', meta: true, shift: true }, platform: 'darwin' },
    { input: { key: 'j', meta: true, alt: true }, platform: 'darwin' },
    { input: { key: 'j', meta: true, control: true }, platform: 'darwin' },
    { input: { key: 'j', control: true }, platform: 'darwin' },
    { input: { key: 'c', meta: true }, platform: 'darwin' },
    { input: { key: 'w', meta: true }, platform: 'darwin' },
    { input: { type: 'keyUp', key: 'j', meta: true }, platform: 'darwin' },
  ];
  for (const row of kept) assert.equal(frameShellChord(input(row.input), row.platform), null, JSON.stringify(row.input));
});

const press = (code, held = {}) => ({ code, meta: false, control: false, shift: false, alt: false, ...held });
const rebound = {
  browser: [press('KeyN', { meta: true, alt: true }), press('Tab', { control: true })],
  frame: [press('KeyK', { meta: true, shift: true })],
  closePane: press('KeyW', { meta: true, alt: true }),
};

test('once a window sent its keys, forwards those and releases the defaults', () => {
  const next = input({ code: 'KeyN', key: '˜', meta: true, alt: true });
  assert.deepEqual(forwardedShellChord(next, 'darwin', rebound), { code: 'KeyN', key: '˜', meta: true, control: false, shift: false, alt: true });
  assert.equal(forwardedShellChord(input({ code: 'KeyN', key: 'n', meta: true }), 'darwin', rebound), null);
  assert.equal(frameShellChord(input({ code: 'KeyK', key: 'K', meta: true, shift: true }), 'darwin', rebound)?.key, 'K');
  assert.equal(frameShellChord(input({ code: 'KeyK', key: 'k', meta: true }), 'darwin', rebound), null);
  assert.equal(forwardedShellChord(input({ code: 'KeyN', key: 'n', meta: true, alt: true, control: true }), 'darwin', rebound), null, 'every modifier must match');
  assert.ok(forwardedShellChord(input({ code: 'Tab', key: 'Tab', control: true }), 'darwin', rebound));
  assert.equal(forwardedShellChord(input({ type: 'keyUp', code: 'Tab', key: 'Tab', control: true }), 'darwin', rebound), null);
});

test('close pane can be rebound or unbound without taking Close Window', () => {
  assert.equal(isClosePaneShortcut(input({ code: 'KeyW', meta: true }), 'darwin', rebound), false);
  assert.equal(isClosePaneShortcut(input({ code: 'KeyW', meta: true, alt: true }), 'darwin', rebound), true);
  assert.equal(isClosePaneShortcut(input({ code: 'KeyW', meta: true, shift: true }), 'darwin', rebound), false);
  assert.equal(isClosePaneShortcut(input({ code: 'KeyW', meta: true, alt: true }), 'darwin', { ...rebound, closePane: null }), false);
});

test('a payload that is not keys is ignored', () => {
  assert.deepEqual(shortcuts.readShellKeys(rebound), rebound);
  assert.deepEqual(shortcuts.readShellKeys({ browser: [], frame: [], closePane: null }), { browser: [], frame: [], closePane: null });
  for (const invalid of [
    null, [], {}, { ...rebound, closePane: undefined }, { ...rebound, frame: [{ code: 'KeyJ', meta: 'yes', control: false, shift: false, alt: false }] },
    { ...rebound, browser: Array(65).fill(press('KeyN', { meta: true })) }, { ...rebound, browser: [press('Key N', { meta: true })] },
    { ...rebound, browser: [press('x'.repeat(40), { meta: true })] },
  ]) {
    assert.equal(shortcuts.readShellKeys(invalid), null, JSON.stringify(invalid).slice(0, 80));
  }
});
