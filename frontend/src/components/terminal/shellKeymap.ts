import { chordFromEvent } from '../../lib/chord';
import { textFieldOwns, type KeymapCommandId, type ResolvedKeymap } from '../../state/keymap';

export const CAPTURE_COMMANDS: ReadonlySet<KeymapCommandId> = new Set([
  'palette.toggle', 'nav.settings', 'companion.ask', 'companion.today',
]);

export function isShellTextField(el: Element | null): boolean {
  return el instanceof HTMLElement && (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable);
}

// In a terminal only these run, as before customizable keys: the palette,
// Settings, the agent, pane controls and history. Navigation such as Mod+M is terminal input.
const TERMINAL_TYPING_COMMANDS: ReadonlySet<KeymapCommandId> = new Set([
  ...CAPTURE_COMMANDS, 'pane.next', 'pane.previous', 'artifacts.toggle', 'pane.find',
  'pane.close', 'pane.zoom', 'nav.back', 'nav.forward', 'thread.new', 'pane.new', 'branch.blank',
]);

/**
 * The command a press runs here, or null: the one focus policy for both
 * phases and for desktop replay. In a text field the field keeps its editing
 * keys (textFieldOwns); in a terminal only the commands that always worked
 * there run, since off a Mac Ctrl is Mod and Ctrl+M or Ctrl+K are the shell's.
 * On a Mac ⌃ is never ⌘, so ⌃K, ⌃W and the like stay the field's or the terminal's.
 */
export function shellCommandForEvent(event: KeyboardEvent, keymap: ResolvedKeymap, focus: Element | null): KeymapCommandId | null {
  const chord = chordFromEvent(event);
  const command = chord ? keymap.commandOf(chord) : null;
  if (!chord || !command) return null;
  if (focus?.closest('.xterm')) {
    return command !== 'action.terminal' && (!isShellTextField(focus) || TERMINAL_TYPING_COMMANDS.has(command)) ? command : null;
  }
  return isShellTextField(focus) && textFieldOwns(chord) ? null : command;
}

/** True only for a command handled in this phase; callers supply guarded actions. */
export function dispatchShellCommand(
  event: KeyboardEvent,
  keymap: ResolvedKeymap,
  focus: Element | null,
  phase: 'capture' | 'bubble',
  handlers: Partial<Record<KeymapCommandId, () => void>>,
): boolean {
  const command = shellCommandForEvent(event, keymap, focus);
  if (!command || CAPTURE_COMMANDS.has(command) !== (phase === 'capture')) return false;
  const run = handlers[command];
  if (!run) return false;
  run();
  return true;
}
