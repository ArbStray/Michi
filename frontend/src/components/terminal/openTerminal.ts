import { toast } from 'sonner';

/** Frames to wait for a new terminal's xterm to mount (its Dashboard may be mounting too). */
const FOCUS_FRAMES = 30;

/** Put the keyboard in a terminal pane's xterm, once it is on screen. */
function focusTerminalInput(paneId: string, frames = FOCUS_FRAMES): void {
  requestAnimationFrame(() => {
    const input = document.querySelector<HTMLElement>(`[data-pane-id="${paneId}"] .xterm-helper-textarea`);
    if (input) input.focus();
    else if (frames > 0) focusTerminalInput(paneId, frames - 1);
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
