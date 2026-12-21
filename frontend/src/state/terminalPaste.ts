type Writer = (data: string) => void;
type Paste = { data: string; resolve(): void; reject(error: Error): void };
const writers = new Map<string, Writer>();
const pending = new Map<string, Paste[]>();
const failures = new Map<string, Error>();

export class TerminalExitedError extends Error {}
export const terminalHasExited = (paneId: string) => failures.get(paneId) instanceof TerminalExitedError;

/** Resolves when handed to the existing input path, never retries uncertain delivery. */
export function pasteIntoTerminal(paneId: string, command: string): Promise<void> {
  const data = `\x1b[200~${command}\x1b[201~`;
  return new Promise((resolve, reject) => {
    const failure = failures.get(paneId);
    if (failure) { reject(failure); return; }
    const writer = writers.get(paneId);
    if (writer) { writer(data); resolve(); }
    else pending.set(paneId, [...(pending.get(paneId) ?? []), { data, resolve, reject }]);
  });
}

export function bindTerminalPaste(paneId: string, writer: Writer): () => void {
  failures.delete(paneId);
  writers.set(paneId, writer);
  const queued = pending.get(paneId);
  pending.delete(paneId);
  queued?.forEach((paste) => {
    try { writer(paste.data); paste.resolve(); }
    catch (error) { paste.reject(error instanceof Error ? error : new Error('Couldn’t send input to the terminal.')); }
  });
  return () => { if (writers.get(paneId) === writer) writers.delete(paneId); };
}

export function failTerminalPaste(paneId: string, error = new TerminalExitedError('The terminal has exited.')): void {
  writers.delete(paneId);
  failures.set(paneId, error);
  pending.get(paneId)?.forEach((paste) => paste.reject(error));
  pending.delete(paneId);
}

export function clearTerminalPaste(paneId: string): void {
  failTerminalPaste(paneId, new Error('The terminal was closed.'));
  failures.delete(paneId);
}
