import type { Input } from 'electron';
import type { BrowserShellChord, DesktopShellKeys, ShellKeyMatcher } from 'michi-shared';

type PaneShortcutInput = Pick<Input, 'type' | 'key' | 'meta' | 'control' | 'shift' | 'alt'> & Partial<Pick<Input, 'code'>>;
type ShellChord = BrowserShellChord;

/**
 * The renderer's keymap (frontend/src/state/keymap.ts) decides which keys
 * main hands back; it sends them as physical keys with the exact modifiers
 * (frontend/src/hooks/useDesktopShellChords.ts), so main only compares fields
 * and loads no workspace package at runtime. Until a window has sent its keys,
 * the default chords below apply, as before customizable keys.
 */
const MAX_KEYS = 64;
const CODE = /^[A-Za-z][A-Za-z0-9]{0,31}$/;

function readMatcher(value: unknown): ShellKeyMatcher | null {
  if (!value || typeof value !== 'object') return null;
  const m = value as Record<string, unknown>;
  return typeof m.code === 'string' && CODE.test(m.code)
    && [m.meta, m.control, m.shift, m.alt].every((flag) => typeof flag === 'boolean')
    ? { code: m.code, meta: m.meta as boolean, control: m.control as boolean, shift: m.shift as boolean, alt: m.alt as boolean }
    : null;
}

/** The keys a window sent, or null when the payload is not one (the window's last good keys stay). */
export function readShellKeys(value: unknown): DesktopShellKeys | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const keys = value as Record<string, unknown>;
  const list = (items: unknown) => (Array.isArray(items) && items.length <= MAX_KEYS ? items.map(readMatcher) : null);
  const browser = list(keys.browser);
  const frame = list(keys.frame);
  const closePane = keys.closePane === null ? null : readMatcher(keys.closePane);
  if (!browser || !frame || browser.includes(null) || frame.includes(null) || (keys.closePane !== null && !closePane)) return null;
  return { browser: browser as ShellKeyMatcher[], frame: frame as ShellKeyMatcher[], closePane };
}

function matchesKey(input: PaneShortcutInput, key: ShellKeyMatcher): boolean {
  return input.type === 'keyDown' && input.code === key.code && input.meta === key.meta
    && input.control === key.control && input.shift === key.shift && input.alt === key.alt;
}

function replay(input: PaneShortcutInput): ShellChord {
  return { ...(input.code ? { code: input.code } : {}), key: input.key, meta: input.meta, control: input.control, shift: input.shift, alt: input.alt };
}

/**
 * ⌘ on macOS, Ctrl elsewhere, never both. A Browser pane cannot tell whether
 * the page is typing, so macOS Ctrl chords (Ctrl+T transposes) stay the page's.
 */
function platformModifier(input: PaneShortcutInput, platform: NodeJS.Platform): boolean {
  return platform === 'darwin'
    ? input.meta && !input.control
    : input.control && !input.meta;
}

/**
 * Native WebContentsViews do not bubble keyboard events into the host renderer.
 * Match the host shell's close-pane shortcut without stealing modified variants
 * such as Shift+Cmd+W (which remains the native Close Window accelerator).
 */
export function isClosePaneShortcut(input: PaneShortcutInput, platform = process.platform, keys?: DesktopShellKeys): boolean {
  if (keys) return !!keys.closePane && matchesKey(input, keys.closePane);
  if (input.type !== 'keyDown' || input.key.toLowerCase() !== 'w' || input.shift || input.alt) return false;
  return platformModifier(input, platform);
}

/**
 * The other shell chords a focused Browser pane hands back for the renderer to
 * replay: pane cycling, new pane, new thread, the assistant and Settings. ⌘K and ⌘[ ⌘]
 * stay the page's, since sites use them for their own palette and history.
 */
export function forwardedShellChord(input: PaneShortcutInput, platform = process.platform, keys?: DesktopShellKeys): ShellChord | null {
  if (keys) return keys.browser.some((key) => matchesKey(input, key)) ? replay(input) : null;
  if (input.type !== 'keyDown' || input.alt) return null;
  const key = input.key.toLowerCase();
  const forwarded = key === 'tab'
    ? input.control && !input.meta
    : !input.shift && platformModifier(input, platform) && (key === 't' || key === 'n' || key === 'j' || key === ',');
  return forwarded ? replay(input) : null;
}

/**
 * The shell chords that work from any focus (⌘J, ⇧⌘J, ⌘K, ⌘,), when pressed
 * in an iframe of the window: a preview or a component. Keys pressed there
 * never reach the shell's document, so main hands these back to replay.
 */
export function frameShellChord(input: PaneShortcutInput, platform = process.platform, keys?: DesktopShellKeys): ShellChord | null {
  if (keys) return keys.frame.some((key) => matchesKey(input, key)) ? replay(input) : null;
  if (input.type !== 'keyDown' || input.alt || !platformModifier(input, platform)) return null;
  const key = input.key.toLowerCase();
  const forwarded = key === 'j' || (!input.shift && (key === 'k' || key === ','));
  return forwarded ? replay(input) : null;
}
