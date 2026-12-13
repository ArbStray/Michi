import type { TurnChangeEvent } from '../routes/chatStreamEvents';

/**
 * What one turn's runtime reported it changed (runtime events file_change and turn_diff), as chatHub
 * collects them while the turn runs; services/review/turnChanges.ts turns it into the turn's record.
 */
export interface FileSides {
  /** undefined: not known. null: the file did not exist before the turn. */
  before?: string | null;
  /** undefined: not known. null: the turn deleted it. */
  after?: string | null;
}

/**
 * One turn's change events, in order: the first `before` and the last `after` of each path are the
 * turn's change to it. A runtime's own turn diff, when it sends one, is the whole answer and the
 * latest replaces the others.
 */
export class TurnChangeCollector {
  private turnDiff: string | null = null;
  private readonly files = new Map<string, FileSides>();

  add(event: TurnChangeEvent): void {
    if (event.kind === 'turn_diff') {
      this.turnDiff = event.diff;
      return;
    }
    const seen = this.files.get(event.path);
    if (!seen) {
      this.files.set(event.path, {
        ...(event.before !== undefined ? { before: event.before } : {}),
        ...(event.after !== undefined ? { after: event.after } : {}),
      });
      return;
    }
    if (event.after !== undefined) seen.after = event.after;
    else delete seen.after;
  }

  get empty(): boolean {
    return this.turnDiff === null && this.files.size === 0;
  }

  /** @internal For buildTurnChanges. */
  entries(): { turnDiff: string | null; files: ReadonlyMap<string, FileSides> } {
    return { turnDiff: this.turnDiff, files: this.files };
  }
}
