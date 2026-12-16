import type { BackgroundTurnConsumer } from '../contract/host';
import { ownerMode, type IdleReleaseVerdict, type RuntimeSessionOwner } from '../contract/types';
import { assertReleaseOwnership } from './release';
import type { PendingSessionAcquisitions } from './sessionAcquisition';

/**
 * Why a live session ends (T3 Code's session manager): the host's idle
 * sweep, a native failure, an explicit host release, or runtime shutdown.
 */
export type SessionReleaseReason = 'idle_timeout' | 'runtime_error' | 'manual_shutdown' | 'server_shutdown';

/**
 * What one native process serves: one session (Claude CLI, an isolated ACP
 * worker), every session (Codex app-server), or every session in one folder
 * (kiro-cli). Closing a scope ends every session in it.
 */
export type ProcessTopology = 'per-session' | 'shared-daemon' | 'per-cwd';

/** Idle retention when the host gives none: short when the next message resumes natively, long when it replays. */
export function sessionIdleTimeout(nativeResume: boolean): number {
  return nativeResume ? 2 * 60_000 : 30 * 60_000;
}

/** Declared per runtime; nothing in the owner branches on a runtime id. */
export interface SessionLifecyclePolicy {
  topology: ProcessTopology;
  nativeResume: boolean;
  /** The host's configured retention; zero keeps every session. Absent: sessionIdleTimeout(nativeResume). */
  idleTimeoutMs?: number;
  /** Most processes (or, on a shared daemon, sessions) at once, counting starts. Absent: unlimited. */
  processCap?: number | (() => number);
  /** Pre-started processes kept per pool slot; they count against processCap. */
  warmPoolSize?: number;
}

/** What the adapter's native state says about one idle candidate. */
export type NativeIdleState =
  | { since: number }
  | { blocker: string }
  | { verdict: IdleReleaseVerdict };

export interface SessionLifecycleOptions extends SessionLifecyclePolicy {
  /** The host's turns: a completed visible answer may still leave the owner turn active. */
  turns: () => Pick<BackgroundTurnConsumer, 'isActive' | 'isOwnerTurnActive' | 'hasPendingSelfTurn'> | undefined;
  /** The live session's owner under a public id. */
  owner: (id: string) => RuntimeSessionOwner | undefined;
  acquisitions: Pick<PendingSessionAcquisitions<unknown>, 'has' | 'release'>;
  /** Native busy, background and recovery state stays with the protocol adapter. */
  nativeIdle: (id: string, now: number) => NativeIdleState;
  /**
   * Ends the session's native resources behind the release barrier. The
   * owner has checked the owner it knows; an adapter that delegates sessions
   * elsewhere (an isolated ACP worker) checks `expectedOwner` there too.
   */
  dispose: (id: string, reason: SessionReleaseReason, expectedOwner?: RuntimeSessionOwner) => Promise<void>;
  onError?: (error: unknown) => void;
}

/**
 * Owns every session of one runtime scope (T3 Code's session manager): the
 * idle verdict, release with a typed reason behind the acquisition barrier,
 * process admission under the cap, periodic upkeep on one shared timer,
 * retirement of a process whose stop is unconfirmed, and shutdown order.
 * The adapter implements spawn, stop and resume, never these rules.
 *
 * The host's sweep (chatManager.releaseIdleSessions) asks idleRelease and
 * then releases under its restore lock; a runtime never idles out its own
 * chats, so no release races the host's binding and native-resume checks.
 */
export class SessionLifecycleOwner {
  readonly idleTimeoutMs: number;
  readonly topology: ProcessTopology;
  /** Read at each admission: an adapter may resize its cap (Kiro's tests do). */
  get processCap(): number {
    const cap = this.options.processCap;
    return (typeof cap === 'function' ? cap() : cap) ?? Infinity;
  }
  readonly warmPoolSize: number;
  private closing = false;
  private shutdownWork: Promise<void> | undefined;
  private readonly scheduled = new Set<() => void>();
  private readonly running = new Set<Promise<void>>();

  constructor(private readonly options: SessionLifecycleOptions) {
    this.topology = options.topology;
    this.idleTimeoutMs = options.idleTimeoutMs ?? sessionIdleTimeout(options.nativeResume);
    this.warmPoolSize = options.warmPoolSize ?? 0;
  }

  get isClosing(): boolean { return this.closing; }

  /**
   * A turn still owns this chat's session: its foreground stream, its
   * durable owner turn (which outlives the visible answer) or a queued
   * self-turn. Agent Runs and other headless owners have their own lifecycle.
   */
  ownerTurnActive(owner: RuntimeSessionOwner | undefined): boolean {
    if (!owner || ownerMode(owner) !== 'interactive') return false;
    const turns = this.options.turns();
    if (!turns) return false;
    return turns.isActive(owner.key) || turns.isOwnerTurnActive(owner.key) || turns.hasPendingSelfTurn(owner.key);
  }

  /** AgentRuntime.idleRelease: the rules every runtime shares, then the adapter's native state. */
  idleRelease(id: string, now: number): IdleReleaseVerdict {
    const keep = (reason: string): IdleReleaseVerdict => ({ action: 'keep', reason });
    if (!(this.idleTimeoutMs > 0)) return keep('disabled');
    if (this.closing || this.options.acquisitions.has(id)) return keep('acquiring');
    const owner = this.options.owner(id);
    if (!owner) return keep('unknown_session');
    if (ownerMode(owner) !== 'interactive') return keep('not_chat');
    if (this.ownerTurnActive(owner)) return keep('owner_turn');
    const state = this.options.nativeIdle(id, now);
    if ('blocker' in state) return keep(state.blocker);
    if ('verdict' in state) return state.verdict;
    return now - state.since < this.idleTimeoutMs ? keep('recent') : { action: 'release' };
  }

  /**
   * Ends a live session behind its acquisition barrier, so a concurrent
   * acquisition waits for native cleanup. A stale caller's owner is refused
   * before anything stops. An idle_timeout release asks idleRelease again
   * inside the barrier and keeps a session that became busy meanwhile.
   */
  release(id: string, expectedOwner: RuntimeSessionOwner | undefined, reason: SessionReleaseReason): Promise<void> {
    return this.options.acquisitions.release(id, async () => {
      const owner = this.options.owner(id);
      if (owner) assertReleaseOwnership(owner, expectedOwner);
      if (owner && reason === 'idle_timeout' && this.idleRelease(id, Date.now()).action !== 'release') return;
      await this.options.dispose(id, reason, expectedOwner);
    });
  }

  /**
   * Admits one more process (or shared-daemon session): while at the cap,
   * evicts what the adapter can spare, else throws its cap error. The last
   * check and `reserve` run in one synchronous step, so concurrent callers
   * cannot overshoot the cap. Eviction never takes a session whose owner
   * turn is active (ownerTurnActive).
   */
  async admit<T>(count: () => number, evict: (() => Promise<boolean>) | null, capError: () => Error, reserve: () => T): Promise<Awaited<T>> {
    while (evict && count() >= this.processCap) {
      if (!await evict()) break;
    }
    if (count() >= this.processCap) throw capError();
    return await reserve();
  }

  /** Periodic upkeep (a replaced binary, a quiet pool) on the shared lifecycle timer; stops at shutdown. */
  every(intervalMs: number, run: () => Promise<void> | void): () => void {
    let cancel = () => {};
    let stopped = false;
    const tick = () => {
      if (stopped || this.closing) return;
      cancel = this.schedule(intervalMs, async () => {
        try { await run(); } finally { tick(); }
      });
    };
    tick();
    return () => { stopped = true; cancel(); };
  }

  /** One deadline on the shared lifecycle timer; cancelled at shutdown, and shutdown waits for one that runs. */
  schedule(delayMs: number, run: () => Promise<void> | void): () => void {
    if (this.closing) return () => {};
    let cancel = () => {};
    const unschedule = deadlines.schedule(delayMs, () => {
      this.scheduled.delete(cancel);
      if (this.closing) return;
      const work = Promise.resolve().then(run);
      this.running.add(work);
      void work.catch((error) => this.options.onError?.(error)).finally(() => this.running.delete(work));
    });
    cancel = () => { unschedule(); this.scheduled.delete(cancel); };
    this.scheduled.add(cancel);
    return cancel;
  }

  /**
   * Stops producers (timers, admission), lets running upkeep finish, then
   * runs the adapter's phases in order: in-flight starts, live sessions,
   * shared scopes. Every phase runs even when an earlier one failed, so a
   * failed close never leaves another process tree running.
   */
  shutdown(...phases: Array<() => Promise<unknown> | unknown>): Promise<void> {
    if (this.shutdownWork) return this.shutdownWork;
    this.closing = true;
    for (const cancel of [...this.scheduled]) cancel();
    this.scheduled.clear();
    const work = (async () => {
      await Promise.allSettled(this.running);
      const errors: unknown[] = [];
      for (const phase of phases) {
        try { await phase(); } catch (error) { errors.push(error); }
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length) throw new AggregateError(errors, 'Runtime shutdown did not stop every resource');
    })();
    this.shutdownWork = work;
    // A failed shutdown may be retried; admission stays closed.
    void work.catch(() => { if (this.shutdownWork === work) this.shutdownWork = undefined; });
    return work;
  }
}

/**
 * The one stop in flight for a native process, published before the first
 * signal (an exit can reenter cleanup synchronously) and cleared once it
 * settles: a stop that could not confirm the exit is retried by the next
 * caller, never reported as done.
 */
export class ProcessRetirement {
  private work: Promise<void> | null = null;

  get pending(): Promise<void> | null { return this.work; }

  run(stop: () => Promise<void>): Promise<void> {
    if (this.work) return this.work;
    const work = Promise.resolve().then(stop);
    this.work = work;
    void work.finally(() => { if (this.work === work) this.work = null; }).catch(() => {});
    return work;
  }
}

interface Deadline {
  at: number;
  run: () => void;
}

/**
 * One timer for every lifecycle owner in the process. Protocol deadlines (a
 * cancel acknowledgement, an RPC timeout) stay with their protocol.
 */
class LifecycleDeadlines {
  private readonly jobs = new Set<Deadline>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private nextAt = Infinity;

  schedule(delayMs: number, run: () => void): () => void {
    const job = { at: Date.now() + Math.max(0, delayMs), run };
    this.jobs.add(job);
    this.arm();
    return () => { if (this.jobs.delete(job)) this.arm(); };
  }

  private arm(): void {
    let at = Infinity;
    for (const job of this.jobs) at = Math.min(at, job.at);
    if (at === this.nextAt && this.timer) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.nextAt = at;
    if (!Number.isFinite(at)) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.nextAt = Infinity;
      const now = Date.now();
      const due = [...this.jobs].filter((job) => job.at <= now);
      for (const job of due) this.jobs.delete(job);
      for (const job of due) {
        try { job.run(); } catch { /* each owner reports its own errors */ }
      }
      this.arm();
    }, Math.max(0, at - Date.now()));
    this.timer.unref?.();
  }
}

const deadlines = new LifecycleDeadlines();
