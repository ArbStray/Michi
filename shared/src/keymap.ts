/**
 * The user's keyboard shortcut changes (Settings › Keyboard shortcuts), a
 * server pref machines that sync settings share. Only changes from the
 * defaults are kept, as in VS Code's keybindings.json: a command's id maps to
 * its chord, or to null once the user took its key away. The commands and
 * their defaults are the frontend's (frontend/src/state/keymap.ts); this file
 * validates their shape and converts presses consistently in main and renderer.
 *
 * A chord is `[Ctrl+][Alt+][Shift+][Mod+]<Key>`, modifiers in that order. Mod
 * is ⌘ on a Mac and Ctrl elsewhere, so one chord works on every machine; Ctrl
 * is the Mac's ⌃ and folds into Mod elsewhere. Key is a named key or the one
 * character the key types without modifiers in the user's layout, letters in
 * upper case: `Mod+K`, `Shift+Mod+T`, `Ctrl+Tab`, `Mod+[`, `Mod++`.
 */
export type Chord = string;
export type KeybindingOverrides = Readonly<Record<string, Chord | null>>;

export const CHORD_MODIFIERS = ['Ctrl', 'Alt', 'Shift', 'Mod'] as const;
export type ChordModifier = (typeof CHORD_MODIFIERS)[number];

export const NAMED_KEYS: readonly string[] = [
  'Enter', 'Tab', 'Space', 'Backspace', 'Delete', 'Escape',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown',
  ...Array.from({ length: 19 }, (_, i) => `F${i + 1}`),
];

/** More than any keymap has commands; a bigger value is not a user's. */
export const MAX_KEYBINDING_OVERRIDES = 200;
const COMMAND_ID = /^[a-z][a-zA-Z0-9]*(?:[.-][a-zA-Z0-9]+)*$/;
const COMMAND_ID_MAX = 64;

export interface ParsedChord { modifiers: ChordModifier[]; key: string }

/** A chord's modifiers and key, or null when it is not one (wrong order, a repeated modifier, an unknown key). */
export function parseChord(chord: unknown): ParsedChord | null {
  if (typeof chord !== 'string' || chord.length === 0 || chord.length > 40) return null;
  // `+` itself can be a key (unshifted on some layouts): `Mod++`.
  const plusKey = chord === '+' || chord.endsWith('++');
  const parts = (plusKey ? chord.slice(0, -1) : chord).split('+');
  const key = plusKey ? '+' : parts.pop()!;
  if (plusKey) parts.pop();
  let rank = -1;
  const modifiers: ChordModifier[] = [];
  for (const part of parts) {
    const at = CHORD_MODIFIERS.indexOf(part as ChordModifier);
    if (at <= rank) return null;
    rank = at;
    modifiers.push(part as ChordModifier);
  }
  return isChordKey(key) ? { modifiers, key } : null;
}

function isChordKey(key: string): boolean {
  if (NAMED_KEYS.includes(key)) return true;
  const chars = [...key];
  return chars.length === 1 && !/[\s\p{C}]/u.test(key) && key === key.toUpperCase();
}

export function isChord(value: unknown): value is Chord {
  return parseChord(value) !== null;
}

export function isKeybindingOverrides(value: unknown): value is KeybindingOverrides {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.length <= MAX_KEYBINDING_OVERRIDES && entries.every(([id, chord]) =>
    id.length <= COMMAND_ID_MAX && COMMAND_ID.test(id) && (chord === null || isChord(chord)));
}

/** DOM and Electron input share this layout-independent press shape. */
export interface KeyPress {
  code: string;
  key: string;
  altKey: boolean;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

export interface ChordOptions {
  mac: boolean;
  layout?: ReadonlyMap<string, string>;
}

/** A chord as this platform reads it: off a Mac, Ctrl is Mod. */
export function normalizeChordForPlatform(chord: unknown, { mac }: Pick<ChordOptions, 'mac'>): Chord | null {
  const parsed = parseChord(chord);
  if (!parsed) return null;
  const mods = new Set(parsed.modifiers.map((mod) => (!mac && mod === 'Ctrl' ? 'Mod' : mod)));
  return [...CHORD_MODIFIERS.filter((mod) => mods.has(mod)), parsed.key].join('+');
}

const US_KEYS: Readonly<Record<string, string>> = {
  Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
  Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', IntlBackslash: '\\', IntlYen: '¥', IntlRo: '\\',
};
const MODIFIER_CODE = /^(?:Shift|Control|Alt|Meta|OS)(?:Left|Right)?$|^(?:CapsLock|Fn|FnLock|NumLock)$/;
const MODIFIER_KEY = new Set(['Shift', 'Control', 'Alt', 'Meta', 'OS', 'CapsLock', 'Fn', 'AltGraph', 'Dead', 'Process', 'Unidentified']);

function oneChar(value: string | undefined): string | null {
  return value && [...value].length === 1 && !/[\s\p{C}]/u.test(value) ? value.toUpperCase() : null;
}

/** The key part of a chord for this press, or null for a modifier on its own. */
export function chordKeyOfPress(event: Pick<KeyPress, 'code' | 'key' | 'altKey' | 'shiftKey'>, { layout }: Pick<ChordOptions, 'layout'> = {}): string | null {
  const { code, key } = event;
  if (MODIFIER_CODE.test(code) || MODIFIER_KEY.has(key)) return null;
  if (code === 'NumpadEnter') return 'Enter';
  if (NAMED_KEYS.includes(code)) return code;
  if (code === '' && NAMED_KEYS.includes(key)) return key;
  if (key === ' ') return 'Space';
  const fromLayout = oneChar(layout?.get(code));
  if (fromLayout) return fromLayout;
  // `key` is the character typed: right only when no ⌥ or ⇧ changed it.
  const typed = !event.altKey && !event.shiftKey ? oneChar(key) : null;
  if (typed) return typed;
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^(?:Digit|Numpad)\d$/.test(code)) return code.slice(-1);
  return US_KEYS[code] ?? oneChar(key);
}

/** The pure press conversion; callers filter composition before invoking it. */
export function chordFromPress(event: KeyPress, options: ChordOptions): Chord | null {
  const { mac } = options;
  if (!mac && event.metaKey) return null;
  const key = chordKeyOfPress(event, options);
  if (!key) return null;
  const down: Record<ChordModifier, boolean> = {
    Ctrl: mac && event.ctrlKey, Alt: event.altKey, Shift: event.shiftKey, Mod: mac ? event.metaKey : event.ctrlKey,
  };
  return [...(Object.keys(down) as ChordModifier[]).filter((mod) => down[mod]), key].join('+');
}
