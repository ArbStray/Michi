import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resolveKeymap } from '../state/keymap';
import { replayShellChord } from '../lib/electronBridge';
import { chordFromEvent, setKeyboardLayoutForTest } from '../lib/chord';
import { desktopShellKeys, useDesktopShellChords } from './useDesktopShellChords';

vi.mock('../lib/platform', () => ({ IS_MAC: true }));
const state = vi.hoisted(() => ({ overrides: {} as Record<string, string | null> }));
vi.mock('../state/prefs', () => ({
  usePrefsContext: () => ({ prefs: { keybindings: state.overrides } }),
}));

const key = (code: string, held: Partial<Record<'meta' | 'control' | 'shift' | 'alt', boolean>> = {}) =>
  ({ code, meta: false, control: false, shift: false, alt: false, ...held });

beforeEach(() => { state.overrides = {}; });
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete window.electron;
  setKeyboardLayoutForTest(null);
});

it('sends the default keys as physical keys with exact modifiers', () => {
  expect(desktopShellKeys(resolveKeymap({}))).toEqual({
    browser: [key('Comma', { meta: true }), key('KeyT', { meta: true }), key('Tab', { control: true }),
      key('Tab', { control: true, shift: true }), key('KeyN', { meta: true }), key('KeyJ', { meta: true })],
    frame: [key('KeyK', { meta: true }), key('Comma', { meta: true }), key('KeyJ', { meta: true }), key('KeyJ', { meta: true, shift: true })],
    closePane: key('KeyW', { meta: true }),
  });
});

it('follows the layout: the key printed [ on a JIS keyboard', () => {
  setKeyboardLayoutForTest(new Map([['BracketRight', '['], ['BracketLeft', '@']]));
  const keys = desktopShellKeys(resolveKeymap({ 'thread.new': 'Mod+[' }));
  expect(keys.browser).toContainEqual(key('BracketRight', { meta: true }));
});

it('sends again when the keymap changes, rebound and unbound keys included', async () => {
  const send = vi.fn();
  window.electron = { chooseFolder: async () => ({ canceled: true }), saveMarkdown: async () => ({ canceled: true }), setForwardedKeys: send };
  const { rerender } = renderHook(() => useDesktopShellChords());
  await waitFor(() => expect(send).toHaveBeenCalled());
  expect(send.mock.lastCall?.[0].closePane).toEqual(key('KeyW', { meta: true }));
  state.overrides = { 'thread.new': 'Alt+Mod+N', 'pane.close': null };
  rerender();
  await waitFor(() => expect(send.mock.lastCall?.[0].closePane).toBeNull());
  expect(send.mock.lastCall?.[0].browser).toContainEqual(key('KeyN', { meta: true, alt: true }));
  expect(send.mock.lastCall?.[0].browser).not.toContainEqual(key('KeyN', { meta: true }));
});

it('sends again with the layout read when the window regains focus, and stops once unmounted', async () => {
  const send = vi.fn();
  const getLayoutMap = vi.fn().mockResolvedValue(new Map([['KeyQ', 'a'], ['KeyA', 'q']]));
  vi.stubGlobal('navigator', { keyboard: { getLayoutMap } });
  state.overrides = { 'thread.new': 'Mod+A' };
  window.electron = { chooseFolder: async () => ({ canceled: true }), saveMarkdown: async () => ({ canceled: true }), setForwardedKeys: send };
  const { unmount } = renderHook(() => useDesktopShellChords());
  await waitFor(() => expect(send.mock.lastCall?.[0].browser).toContainEqual(key('KeyQ', { meta: true })));
  getLayoutMap.mockResolvedValue(new Map([['KeyA', 'a'], ['KeyQ', 'q']]));
  act(() => { window.dispatchEvent(new Event('focus')); });
  await waitFor(() => expect(send.mock.lastCall?.[0].browser).toContainEqual(key('KeyA', { meta: true })));
  unmount();
  send.mockClear();
  act(() => { window.dispatchEvent(new Event('focus')); });
  expect(send).not.toHaveBeenCalled();
});

it('mounts in a browser and in older desktop builds', () => {
  expect(() => renderHook(() => useDesktopShellChords()).unmount()).not.toThrow();
  window.electron = { chooseFolder: async () => ({ canceled: true }), saveMarkdown: async () => ({ canceled: true }) };
  expect(() => renderHook(() => useDesktopShellChords()).unmount()).not.toThrow();
});

it('replays the physical code, so the renderer reads the same chord the layout gives', () => {
  setKeyboardLayoutForTest(new Map([['KeyQ', 'a']]));
  const receive = vi.fn((event: KeyboardEvent) => {
    expect(chordFromEvent(event)).toBe('Alt+Mod+A');
    expect(resolveKeymap({ 'thread.new': 'Alt+Mod+A' }).commandOf(chordFromEvent(event)!)).toBe('thread.new');
  });
  window.addEventListener('keydown', receive);
  try {
    replayShellChord({ code: 'KeyQ', key: 'å', meta: true, control: false, shift: false, alt: true });
    expect(receive).toHaveBeenCalledTimes(1);
  } finally {
    window.removeEventListener('keydown', receive);
  }
});
