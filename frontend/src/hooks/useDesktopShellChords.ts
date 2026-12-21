import { useEffect } from 'react';
import type { DesktopShellKeys } from 'michi-shared';
import { loadKeyboardLayout, shellKeyMatcher } from '../lib/chord';
import { getElectron } from '../lib/electronBridge';
import { KEYMAP_COMMANDS, useKeymap, type ResolvedKeymap } from '../state/keymap';

/** The physical keys main hands back for this keymap: every command marked `forward`, in the layout now in use. */
export function desktopShellKeys(keymap: ResolvedKeymap): DesktopShellKeys {
  const keys: DesktopShellKeys = { browser: [], frame: [], closePane: null };
  for (const command of KEYMAP_COMMANDS) {
    const chord = keymap.chordOf(command.id);
    const key = chord ? shellKeyMatcher(chord) : null;
    if (!key) continue;
    if (command.id === 'pane.close') keys.closePane = key;
    else if ('forward' in command) for (const target of command.forward) keys[target].push(key);
  }
  return keys;
}

/** Tells the desktop app which keys to hand back from Browser panes and iframes, again when the keymap or layout changes. */
export function useDesktopShellChords(): void {
  const keymap = useKeymap();
  useEffect(() => {
    const desktop = getElectron();
    if (!desktop?.setForwardedKeys) return;
    let active = true;
    const send = () => { if (active) desktop.setForwardedKeys?.(desktopShellKeys(keymap)); };
    const refresh = () => { void loadKeyboardLayout().then(send); };
    send();
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
    };
  }, [keymap]);
}
