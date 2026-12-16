import { describe, expect, it, vi } from 'vitest';
import { bindTerminalPaste, clearTerminalPaste, failTerminalPaste, pasteIntoTerminal, terminalHasExited, TerminalExitedError } from './terminalPaste';

describe('terminal paste handoff', () => {
  it('waits for the target pane, pastes once without Enter, and never replays after a remount', async () => {
    const write = vi.fn();
    const pasted = pasteIntoTerminal('one', 'echo hello');
    const other = bindTerminalPaste('other', vi.fn());
    expect(write).not.toHaveBeenCalled();
    const off = bindTerminalPaste('one', write);
    await pasted;
    expect(write).toHaveBeenCalledExactlyOnceWith('\x1b[200~echo hello\x1b[201~');
    off();
    const offAgain = bindTerminalPaste('one', write);
    expect(write).toHaveBeenCalledOnce();
    await pasteIntoTerminal('one', 'pwd');
    expect(write).toHaveBeenLastCalledWith('\x1b[200~pwd\x1b[201~');
    offAgain(); other();
  });
  it('closing a pane clears its waiting paste and reports non-delivery', async () => {
    const paste = pasteIntoTerminal('closed', 'pwd');
    clearTerminalPaste('closed');
    await expect(paste).rejects.toThrow('The terminal was closed.');
    const write = vi.fn();
    bindTerminalPaste('closed', write)();
    expect(write).not.toHaveBeenCalled();
  });
  it('an exited shell never consumes a pending command; a live replacement can accept it', async () => {
    const paste = pasteIntoTerminal('ended', 'pwd');
    failTerminalPaste('ended');
    await expect(paste).rejects.toBeInstanceOf(TerminalExitedError);
    expect(terminalHasExited('ended')).toBe(true);
    await expect(pasteIntoTerminal('ended', 'pwd')).rejects.toBeInstanceOf(TerminalExitedError);
    const writer = vi.fn();
    const off = bindTerminalPaste('ended', writer);
    await pasteIntoTerminal('ended', 'echo ready');
    expect(writer).toHaveBeenCalledExactlyOnceWith('\x1b[200~echo ready\x1b[201~');
    off();
    clearTerminalPaste('ended');
  });
});
