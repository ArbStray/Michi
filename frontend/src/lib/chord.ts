import { NAMED_KEYS, chordFromPress, normalizeChordForPlatform, parseChord, type Chord, type ChordModifier, type ShellKeyMatcher } from 'michi-shared';
import { isImeComposing } from './ime';
import { IS_MAC } from './platform';

/**
 * Key presses as keymap chords (shared/src/keymap.ts) and chords as key caps.
 *
 * A chord names the character a key types in the user's layout, without
 * modifiers, so ⌘[ is the key printed [ on a JIS keyboard as on a US one, and
 * ⌥ (which turns U into ¨ on a Mac) does not change what key was pressed. The
 * layout comes from the Keyboard Map API (Chromium, so the desktop app); where
 * it is missing, the unmodified `key`, then the US key at that `code`.
 */

let layout: ReadonlyMap<string, string> | null = null;

interface KeyboardLayoutSource { getLayoutMap?: () => Promise<ReadonlyMap<string, string>> }

/** Reads the current layout; called once at start and again when the window regains focus (a layout switch). */
export async function loadKeyboardLayout(): Promise<void> {
  const keyboard = (globalThis.navigator as { keyboard?: KeyboardLayoutSource } | undefined)?.keyboard;
  try {
    layout = (await keyboard?.getLayoutMap?.()) ?? layout;
  } catch {
    // Not allowed in this frame or browser: the fallbacks below apply.
  }
}

/** @testonly */
export function setKeyboardLayoutForTest(map: ReadonlyMap<string, string> | null): void { layout = map; }


/**
 * The chord this press makes, or null: a modifier on its own, a key an input
 * method is composing, or (off a Mac) one held with the Windows key, the system's.
 */
export function chordFromEvent(event: KeyboardEvent): Chord | null {
  if (isImeComposing(event)) return null;
  return chordFromPress(event, { mac: IS_MAC, layout: layout ?? undefined });
}

/** A chord as this platform reads it: off a Mac, Ctrl is Mod. Null when it is not a chord. */
export function normalizeChord(chord: unknown): Chord | null {
  return normalizeChordForPlatform(chord, { mac: IS_MAC });
}

const MAC_GLYPH: Readonly<Record<ChordModifier, string>> = { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Mod: '⌘' };
const PC_WORD: Readonly<Record<ChordModifier, string>> = { Ctrl: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Mod: 'Ctrl' };
const KEY_LABEL: Readonly<Record<string, string>> = IS_MAC
  ? { Enter: '↵', Escape: 'Esc', Backspace: '⌫', Delete: '⌦', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' }
  : { Escape: 'Esc', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };

/** One key cap per part, modifiers in the platform's order (⌃⌥⇧⌘; Ctrl Alt Shift), as `kbd()` writes them. */
export function chordParts(chord: Chord): string[] {
  const normal = normalizeChord(chord);
  const parsed = normal ? parseChord(normal) : null;
  if (!parsed) return [];
  const names = IS_MAC ? MAC_GLYPH : PC_WORD;
  // Off a Mac, Mod is Ctrl and goes first (Microsoft Style Guide).
  const mods = IS_MAC ? parsed.modifiers : [...parsed.modifiers].sort((a, b) => Number(b === 'Mod') - Number(a === 'Mod'));
  return [...mods.map((mod) => names[mod]), KEY_LABEL[parsed.key] ?? parsed.key];
}

/** The chord as one string, the same text `kbd()` gives for it: ⇧⌘T, Ctrl+Shift+T. */
export function formatChord(chord: Chord): string {
  return chordParts(chord).join(IS_MAC ? '' : '+');
}

const US_CODE_OF: Readonly<Record<string, string>> = {
  '`': 'Backquote', '-': 'Minus', '=': 'Equal', '[': 'BracketLeft', ']': 'BracketRight', '\\': 'Backslash',
  ';': 'Semicolon', "'": 'Quote', ',': 'Comma', '.': 'Period', '/': 'Slash', '¥': 'IntlYen',
};

/** The physical key (KeyboardEvent.code) that types a chord's key in the current layout, or null. */
export function codeOfChordKey(key: string): string | null {
  if (NAMED_KEYS.includes(key)) return key;
  for (const [code, character] of layout ?? []) {
    if (!code.startsWith('Numpad') && character.toUpperCase() === key) return code;
  }
  if (/^[A-Z]$/.test(key)) return `Key${key}`;
  if (/^\d$/.test(key)) return `Digit${key}`;
  return US_CODE_OF[key] ?? null;
}

/** The chord as the desktop app's main process matches it: the physical key and the exact modifiers. */
export function shellKeyMatcher(chord: Chord): ShellKeyMatcher | null {
  const parsed = parseChord(normalizeChord(chord));
  const code = parsed ? codeOfChordKey(parsed.key) : null;
  if (!parsed || !code) return null;
  const held = new Set(parsed.modifiers);
  return {
    code,
    meta: IS_MAC && held.has('Mod'),
    control: IS_MAC ? held.has('Ctrl') : held.has('Mod'),
    shift: held.has('Shift'),
    alt: held.has('Alt'),
  };
}
