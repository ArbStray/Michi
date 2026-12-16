import type { CompanionCheckinKind, CompanionConfigurableSource, CompanionItemDto, CompanionRunDto, CompanionSnapshotDto } from './companion';
import { REMOTE_CREDENTIALS } from './remoteCredentials';

/**
 * The agent's one-line status and its badge count, shared so the panel
 * header, the Topbar button, the backend and the tray menu
 * (CompanionTrayDto, which Electron main shows without loading this package)
 * all say the same thing (DESIGN-v2 §5.1). Moved in W0 from the frontend's
 * state/companion/companionView.ts and companionStore.ts, with the same
 * results for the same input; the W0 review added the §3.8 states, read from
 * the snapshot's activity and status.firstLook. W2-F1a switches the frontend
 * to these and drops its copies (its Chat tab's own "Checking in…" and
 * "Taking a first look…" rows included), W3-H fills CompanionTrayDto with them.
 */

/** How the status reads at a glance; the avatar dot and the tray icon follow it. */
export type CompanionStatusTone = 'ok' | 'working' | 'off' | 'warn';

export interface CompanionStatusLine {
  text: string;
  tone: CompanionStatusTone;
  /**
   * The line is "Checking in…": the panel shows Stop beside it, which lets
   * the user go first (presence `composing: true` preempts the check-in,
   * DESIGN-v2 §3.8). Never set for the welcome ("Saying hello…", F4) or the
   * first look; the tray shows the line without it.
   */
  stoppable?: true;
  /**
   * The line names a source Michi can't check ("Can’t check mail"), or this
   * computer's expired sign-in: the panel's words open Today, whose health
   * line says why and offers Try again or Renew all (companionToday.ts). The
   * tray shows the words alone.
   */
  opensToday?: true;
}

/** How Michi's sentences name a source: "can’t check your mail". */
export const COMPANION_SOURCE_WORDS: Readonly<Record<CompanionConfigurableSource, string>> = Object.freeze({
  michi: 'Michi conversations', cr: 'CRs', pipeline: 'pipelines', email: 'mail', calendar: 'calendar',
});

/** A source Michi failed to check three polls in a row (system_source_error, coordinator.ts), with its word. */
export interface CompanionSourceTrouble {
  item: CompanionItemDto;
  kind: CompanionConfigurableSource | null;
  word: string;
}

/**
 * The sources Michi can't check, from their items: one rule for Today's
 * health line and the status line, so the words never point at a Today that
 * says nothing (a single failed poll marks the status degraded but raises no
 * item, coordinator.ts sourceTrouble).
 */
export function companionSourceTroubles(items: readonly CompanionItemDto[]): CompanionSourceTrouble[] {
  return items.filter((item) => item.subtype === 'system_source_error').map((item) => {
    const raw = typeof item.facts.source === 'string' ? item.facts.source.trim() : '';
    const kind = Object.prototype.hasOwnProperty.call(COMPANION_SOURCE_WORDS, raw) ? raw as CompanionConfigurableSource : null;
    return { item, kind, word: kind ? COMPANION_SOURCE_WORDS[kind] : item.title.replace(/^Couldn’t check your /, '') };
  });
}

/**
 * What companionStatusLine reads; a CompanionSnapshotDto is one. `activity`
 * (snapshot.activity) and `status.firstLook` give the DESIGN-v2 §3.8 states;
 * without them the line reads as before v2 ("Working…"). `items` (the open
 * ones) give the sources Michi can't check.
 */
export interface CompanionStatusLineInput extends Pick<CompanionSnapshotDto, 'settings' | 'status' | 'items'> {
  activity?: readonly Pick<CompanionRunDto, 'kind' | 'outcome'>[];
}

/**
 * The check-in that runs now, from the Activity log: the kind of a run that
 * says `running` and is a turn of the agent's own (every kind but a poll and
 * a follow-up `send`, CompanionCheckinKind); null when none runs.
 */
export function companionCheckinRunning(activity: readonly Pick<CompanionRunDto, 'kind' | 'outcome'>[] | null | undefined): CompanionCheckinKind | null {
  for (const run of activity ?? []) {
    if (run.outcome === 'running' && run.kind !== 'poll' && run.kind !== 'send') return run.kind;
  }
  return null;
}

/**
 * An age in words: "just now" under a minute (and for a time in the
 * future), then "5m ago", "3h ago", "yesterday", "4d ago", "2w ago".
 */
export function companionAgo(at: number, now: number): string {
  const delta = now - at;
  if (delta < 60_000) return 'just now';
  const minutes = Math.floor(delta / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(delta / 3_600_000);
  if (hours < 24) return `${hours}h ago`;
  if (hours < 48) return 'yesterday';
  const days = Math.floor(delta / 86_400_000);
  if (days < 7) return `${days}d ago`;
  return `${Math.floor(days / 7)}w ago`;
}

/**
 * What the agent is doing now, in one line: Off, Paused; while it works,
 * "Saying hello…" for the welcome (no Stop, F4), "Checking in…" for any
 * other check-in (stoppable), "Taking a first look…" before the welcome
 * (status.firstLook), or "Working…" when nothing tells which (DESIGN-v2
 * §3.8); then Auth expired — refresh your credentials; then Can’t check mail (or Can’t
 * check 2 sources) for the sources Today's health line names; or Watching ·
 * checked 2m ago. A source that failed fewer polls than Today waits for
 * (status `degraded` alone) changes nothing here: it retries by itself and
 * there is nothing on Today to open. A running check-in counts only while
 * status.working agrees (as the MVP Chat tab required), so a stale `running`
 * row alone shows nothing.
 */
/**
 * "Off": paused until resumed, which is what Settings' switch and the
 * palette's Turn <name> off set (Q30). "Paused until 14:30" / "Paused until
 * tomorrow 08:00" only for an older timed pause that ends by itself.
 */
function pausedText(until: number | null, now: number): string {
  if (until === null || until <= now) return 'Off';
  const end = new Date(until);
  const clock = `${String(end.getHours()).padStart(2, '0')}:${String(end.getMinutes()).padStart(2, '0')}`;
  return new Date(now).toDateString() === end.toDateString() ? `Paused until ${clock}` : `Paused until tomorrow ${clock}`;
}

export function companionStatusLine(snapshot: CompanionStatusLineInput, now: number): CompanionStatusLine {
  const { settings, status } = snapshot;
  if (status.state === 'off') return { text: 'Off', tone: 'off' };
  if (settings.paused || status.state === 'paused') return { text: pausedText(settings.pausedUntil ?? null, now), tone: 'off' };
  const checkin = status.working ? companionCheckinRunning(snapshot.activity) : null;
  if (checkin === 'welcome') return { text: 'Saying hello…', tone: 'working' };
  if (checkin) return { text: 'Checking in…', tone: 'working', stoppable: true };
  if (status.firstLook === true) return { text: 'Taking a first look…', tone: 'working' };
  if (status.working) return { text: 'Working…', tone: 'working' };
  if (status.auth.valid === false) return { text: 'Auth expired — refresh your credentials', tone: 'warn' };
  const troubles = companionSourceTroubles(snapshot.items);
  if (troubles.length > 0) {
    const what = troubles.length === 1 ? troubles[0].word : `${troubles.length} sources`;
    return { text: `Can’t check ${what}`, tone: 'warn', opensToday: true };
  }
  const checked = status.lastCheckAt === null ? 'not checked yet' : `checked ${companionAgo(status.lastCheckAt, now)}`;
  return { text: `Watching · ${checked}`, tone: 'ok' };
}

/** The badge: needs_you items the user has not seen yet, plus the agent's messages since they last looked. */
export function companionBadgeCount(snapshot: Pick<CompanionSnapshotDto, 'items' | 'counts'> | null | undefined): number {
  if (!snapshot) return 0;
  const needsYou = snapshot.items.filter((item) => item.bucket === 'needs_you' && item.status === 'new').length;
  return needsYou + snapshot.counts.unreadMessages;
}
