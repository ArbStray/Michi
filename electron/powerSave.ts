/**
 * The sleep blocker: Electron's powerSaveBlocker 'prevent-app-suspension'
 * (the system does not suspend the app; the display may still sleep), held
 * while the backend says it is busy (`work_activity` on the desktop feed,
 * attentionNotifications.ts) and released once it is idle, or once the feed
 * is gone (the backend stopped or is restarting; the next connection says
 * again).
 *
 * `preventSleep` in ~/.michi/config.json (no UI) still decides for a user
 * who set it: true holds the blocker all the time, as before, and false never
 * does. Without it Michi follows the work.
 *
 * Nothing here imports `electron`: main injects powerSaveBlocker.
 */

export type PreventSleepMode = 'always' | 'never' | 'while-working';

/** The mode a parsed ~/.michi/config.json asks for; anything but a boolean `preventSleep` is the default. */
export function preventSleepMode(config: unknown): PreventSleepMode {
  const value = config && typeof config === 'object' ? (config as { preventSleep?: unknown }).preventSleep : undefined;
  if (value === true) return 'always';
  if (value === false) return 'never';
  return 'while-working';
}

export interface PowerSaveBlockerApi {
  start(type: 'prevent-app-suspension'): number;
  stop(id: number): void;
}

export interface SleepBlockerOptions {
  blocker: PowerSaveBlockerApi;
  log?(message: string, meta: Record<string, unknown>): void;
}

export class SleepBlocker {
  private id: number | null = null;
  private mode: PreventSleepMode = 'while-working';
  private busy = false;

  constructor(private readonly options: SleepBlockerOptions) {}

  /** The config's mode (read at launch). */
  setMode(mode: PreventSleepMode): void {
    this.mode = mode;
    this.apply();
  }

  /** The backend's latest work_activity; false when the feed dropped. */
  setBusy(busy: boolean): void {
    this.busy = busy;
    this.apply();
  }

  /** Holding the blocker now. */
  holding(): boolean {
    return this.id !== null;
  }

  private apply(): void {
    const wanted = this.mode === 'always' || (this.mode === 'while-working' && this.busy);
    if (wanted && this.id === null) {
      this.id = this.options.blocker.start('prevent-app-suspension');
      this.options.log?.('powerSaveBlocker started', { id: this.id, mode: this.mode });
    } else if (!wanted && this.id !== null) {
      this.options.blocker.stop(this.id);
      this.options.log?.('powerSaveBlocker stopped', { id: this.id, mode: this.mode });
      this.id = null;
    }
  }
}
