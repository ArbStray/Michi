/**
 * Where a Check now stands (shared/src/companionCheck.ts): the coordinator
 * tells this tracker when a source's poll starts, what it reads one item at
 * a time, and what it stored; the tracker keeps the one check and hands
 * every change to `onChange` (the change feed's `companion_check` event).
 *
 * A Check now while one runs joins it: sources it adds start queued, and a
 * source whose poll was already out shows that poll, then the one Check now
 * asked for (`again`). A scheduled poll of a source outside the check, or
 * after its turn in it, changes nothing here. Only memory: a restart forgets
 * it, and the snapshot then says none.
 */

import {
  COMPANION_CHECK_IDS_MAX,
  type CompanionCheckDto,
  type CompanionCheckSource,
  type CompanionCheckSourceState,
  type CompanionConfigurableSource,
} from 'michi-shared';

/** What one poll stored, by item id (repository.applySourcePoll). */
export interface CompanionCheckPollResult {
  state: Extract<CompanionCheckSourceState, 'ok' | 'error' | 'skipped'>;
  detail?: string | null;
  changed?: readonly string[];
  created?: readonly string[];
  resolved?: readonly string[];
  unchanged?: readonly string[];
  /** Check now asked this source for another poll, which is still to come (the one that ended was already out). */
  again?: boolean;
}

/** One step of a poll that reads items one at a time (CompanionPollContext.progress). */
export interface CompanionCheckStep {
  total?: number;
  done?: number;
  reading?: readonly string[];
}

const capped = (list: readonly string[]): string[] => list.slice(0, COMPANION_CHECK_IDS_MAX);

/** Ids of the newest poll win: one id is in one list only. */
function merge(source: CompanionCheckSource, result: CompanionCheckPollResult): void {
  const lists = { changed: result.changed ?? [], created: result.created ?? [], resolved: result.resolved ?? [], unchanged: result.unchanged ?? [] };
  const fresh = new Set(Object.values(lists).flat());
  for (const key of ['changed', 'created', 'resolved', 'unchanged'] as const) {
    const kept = source[key].filter((id) => !fresh.has(id));
    source[key] = capped(key === 'unchanged' ? [...kept, ...lists[key]] : [...lists[key], ...kept]);
  }
}

export class CompanionCheckTracker {
  private check: CompanionCheckDto | null = null;
  private seq = 0;
  private made = 0;

  constructor(private readonly onChange: (check: CompanionCheckDto) => void) {}

  /** The check running, or the last one; a copy. */
  current(): CompanionCheckDto | null {
    return this.check ? structuredClone(this.check) : null;
  }

  /** Check now for these sources; `running` are the ones whose poll is already out. */
  start(kinds: readonly CompanionConfigurableSource[], running: ReadonlySet<CompanionConfigurableSource>, now: number): void {
    if (kinds.length === 0) return;
    if (!this.check || this.check.finishedAt !== null) {
      this.made += 1;
      this.check = { id: `check-${now.toString(36)}-${this.made}`, seq: 0, startedAt: now, finishedAt: null, sources: [], look: 'waiting' };
    }
    for (const kind of kinds) {
      if (this.check.sources.some((source) => source.kind === kind)) continue;
      this.check.sources.push({
        kind, state: running.has(kind) ? 'running' : 'queued', total: null, done: 0, reading: [], detail: null,
        changed: [], created: [], resolved: [], unchanged: [],
      });
    }
    this.changed();
  }

  private open(kind: CompanionConfigurableSource): CompanionCheckSource | null {
    if (!this.check || this.check.finishedAt !== null) return null;
    const source = this.check.sources.find((entry) => entry.kind === kind);
    return source && (source.state === 'queued' || source.state === 'running') ? source : null;
  }

  /** A poll of this source started. */
  pollStarted(kind: CompanionConfigurableSource): void {
    const source = this.open(kind);
    if (!source || source.state === 'running') return;
    Object.assign(source, { state: 'running', total: null, done: 0, reading: [] });
    this.changed();
  }

  /** The running poll reads its items one at a time: how many, how far, and which one now. */
  pollStep(kind: CompanionConfigurableSource, step: CompanionCheckStep): void {
    const source = this.open(kind);
    if (!source || source.state !== 'running') return;
    const next = {
      total: step.total !== undefined ? Math.max(0, Math.floor(step.total)) : source.total,
      done: step.done !== undefined ? Math.max(0, Math.floor(step.done)) : source.done,
      reading: step.reading !== undefined ? capped(step.reading) : source.reading,
    };
    if (next.total === source.total && next.done === source.done && next.reading.join('\n') === source.reading.join('\n')) return;
    Object.assign(source, next);
    this.changed();
  }

  /** The source's poll ended (or never could start: Auth, turned off). */
  pollEnded(kind: CompanionConfigurableSource, result: CompanionCheckPollResult, now: number): void {
    const source = this.open(kind);
    if (!source) return;
    merge(source, result);
    source.reading = [];
    if (result.again && result.state !== 'skipped') {
      source.state = 'queued';
    } else {
      source.state = result.state;
      source.detail = result.state === 'ok' ? null : result.detail ?? null;
      if (source.total !== null) source.done = source.total;
    }
    const check = this.check!;
    if (check.sources.every((entry) => entry.state !== 'queued' && entry.state !== 'running')) check.finishedAt = Math.max(check.startedAt, now);
    this.changed();
  }

  /**
   * Once the sources are done: a check-in started after them (`working`), or
   * ended. `final`: the tick that ran the polls has had its chance to start
   * one, so no check-in yet means none follows.
   */
  settleLook(working: boolean, final: boolean): void {
    const check = this.check;
    if (!check || check.finishedAt === null) return;
    const next = check.look === 'waiting' ? (working ? 'running' : final ? 'none' : 'waiting')
      : check.look === 'running' && !working ? 'done' : check.look;
    if (next === check.look) return;
    check.look = next;
    this.changed();
  }

  private changed(): void {
    if (!this.check) return;
    this.seq += 1;
    this.check.seq = this.seq;
    try {
      this.onChange(structuredClone(this.check));
    } catch {
      // A broken subscriber never stops the engine.
    }
  }
}
