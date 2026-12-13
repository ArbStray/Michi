import { IS_MAC, kbd } from './platform';

export interface DictationShortcut { key: string; mode: 'hold' | 'toggle' }
export const DEFAULT_DICTATION_SHORTCUT: DictationShortcut = { key: 'AltRight', mode: 'hold' };
const modifiers = ['Meta', 'Ctrl', 'Alt', 'Shift'] as const;
type Modifier = typeof modifiers[number];
const glyphs: Record<Modifier, string> = { Meta: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧' };
const symbols: Record<string, string> = {
  Period: '.', Comma: ',', Backslash: '\\', Slash: '/', Semicolon: ';', Quote: "'", Minus: '-',
  Equal: '=', BracketLeft: '[', BracketRight: ']', Backquote: '`', Enter: '↵', Escape: 'Esc',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
};

export function modifierForCode(code: string): Modifier | undefined {
  const side = /^(Meta|Control|Alt|Shift)(Left|Right)$/.exec(code);
  return side ? (side[1] === 'Control' ? 'Ctrl' : side[1] as Modifier) : undefined;
}

export function shortcutFromEvent(event: KeyboardEvent): string {
  if (modifierForCode(event.code)) return event.code;
  return [...eventModifiers(event), event.code].join('+');
}

export function eventModifiers(event: KeyboardEvent): Modifier[] {
  const down = { Meta: event.metaKey, Ctrl: event.ctrlKey, Alt: event.altKey, Shift: event.shiftKey };
  return modifiers.filter(modifier => down[modifier]);
}

export function parseDictationShortcut(key: string) {
  const parts = key.split('+');
  const code = parts.pop()!;
  const modifier = modifierForCode(code);
  const mods = modifiers.filter(mod => parts.includes(mod));
  if (parts.length !== mods.length || !/^[A-Za-z][A-Za-z0-9]*$/.test(code) || code === 'Unidentified') return null;
  if (modifier ? mods.length > 0 : mods.length === 0) return null;
  return { code, modifier, mods };
}

export function formatDictationShortcut(key: string): string {
  const parts = key.split('+');
  const code = parts.pop()!;
  const side = modifierForCode(code);
  if (side) return `${code.endsWith('Right') ? 'Right' : 'Left'} ${IS_MAC ? glyphs[side] : side}`;
  const label = symbols[code] ?? code.replace(/^(?:Key|Digit)(?=[A-Z0-9]$)/, '');
  return IS_MAC ? parts.map(mod => glyphs[mod as Modifier]).join('') + label
    : [...parts, code === 'Enter' ? kbd('enter') : label].join('+');
}

/** The mic's tip: "hold Right ⌥" or "⌘⇧." (toggle). */
export function dictationShortcutTip(shortcut: DictationShortcut | undefined): string {
  const { key, mode } = shortcut ?? DEFAULT_DICTATION_SHORTCUT;
  const label = formatDictationShortcut(key);
  return mode === 'hold' ? `hold ${label}` : label;
}
