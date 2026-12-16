import { toast } from 'sonner';
import { frameDeadline } from '../../lib/frameDeadline';

/** How long to wait for a new terminal's xterm to mount (its Dashboard may be mounting too). */
const FOCUS_WAIT_MS = 500;

/** Put the keyboard in a terminal pane's xterm, once it is on screen. */
function focusTerminalInput(paneId: string, inTime = frameDeadline(FOCUS_WAIT_MS)): void {
  requestAnimationFrame(() => {
    const input = document.querySelector<HTMLElement>(`[data-pane-id="${paneId}"] .xterm-helper-textarea`);
    if (input) input.focus();
    else if (inTime()) focusTerminalInput(paneId, inTime);
  });
}

/** ⌃` and the palette's Open terminal: the Terminal beside the active thread, else a new one, ready to type in. */
export function openTerminal(openTerminalPane: () => string): void {
  try {
    focusTerminalInput(openTerminalPane());
  } catch (error) {
    toast.error(error instanceof Error ? error.message : 'Unable to open terminal');
  }
}
