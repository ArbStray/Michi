/**
 * Ultracode (RuntimeConfigPort.features.ultracode) for one Claude session:
 * the chat's choice, bringing the live process to it, and what the CLI
 * reports of it for the chat's indicator.
 */
import type { SessionUltracodeState } from 'michi-shared';
import { abortable, withDeadline } from '../../core/runtimeLifecycle';
import type { ClaudeSdkTransport } from './claudeSdkTransport';
import { asRecord, SDK_CONTROL_TIMEOUT_MS } from './claudeSessionTypes';
import type { ClaudeSessionCore } from './claudeSessionCore';

type UltracodeCore = Pick<ClaudeSessionCore, 'host' | 'nodeId' | 'owner' | 'ownerUserId' | 'toolProfile' | 'transport' | 'state'
  | 'spawnedBare' | 'supportsModes' | 'publishSessionState'>;

export class ClaudeUltracode {
  /**
   * Ultracode (RuntimeConfigPort.features.ultracode): the chat's choice as
   * last read, what the live process was told (null: unknown, as after a
   * failed change) and what the CLI last reported of it (get_settings).
   */
  wanted = false;
  native: boolean | null = null;
  reported: { active: boolean; available: boolean } | null = null;
  /** Ultracode changes of the live process, one at a time. */
  private op: Promise<void> = Promise.resolve();

  constructor(private readonly s: UltracodeCore) {}

  /**
   * Only an ordinary chat runs Ultracode: it has the Workflow tool. Agent
   * Runs, brokered and restricted sessions and chats with a tool profile (the
   * assistant, custom agents) never do; their spawns pin it off.
   */
  supported(): boolean {
    return this.s.supportsModes() && !this.s.toolProfile;
  }

  /** The chat's Ultracode choice, read from the host; off for other sessions. */
  desired(): boolean {
    if (!this.supported()) return false;
    try {
      return this.s.host.config.features.ultracode?.(this.s.owner, this.s.ownerUserId) === true;
    } catch (error) {
      this.s.host.observability.log('warn', 'chat', 'claude ultracode choice could not be read; leaving it off', {
        nodeId: this.s.nodeId, error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  state(): SessionUltracodeState {
    const reported = this.reported;
    return {
      requested: this.wanted,
      ...(reported ? { active: reported.active && !this.s.spawnedBare, available: reported.available && !this.s.spawnedBare } : {}),
    };
  }

  /**
   * Bring the live process to the chat's Ultracode choice before a turn: a
   * warm process was spawned before it knew the chat, and an earlier change
   * may have failed. A failure leaves the turn to run as the CLI is.
   */
  async reconcile(signal: AbortSignal): Promise<void> {
    // Changes still in flight first: compare with the process as they leave it.
    await abortable(this.op, signal);
    const wanted = this.desired();
    const changed = wanted !== this.wanted;
    this.wanted = wanted;
    const transport = this.s.transport;
    if (transport && this.s.state !== 'crashed' && this.native !== wanted
      && await abortable(this.apply(wanted), signal)) {
      // What took effect is for the indicator: the prompt does not wait for it.
      void this.refreshReport(transport);
    }
    if (changed) this.s.publishSessionState();
  }

  /**
   * Set Ultracode in the live process (the SDK flag-settings layer), after any
   * earlier change. Resolves whether it changed the process; never rejects:
   * a failure is logged and the next turn tries again.
   */
  apply(enabled: boolean): Promise<boolean> {
    const run = this.op.then(async () => {
      const transport = this.s.transport;
      if (!transport || this.s.state === 'crashed' || this.s.state === 'disposed' || this.native === enabled) return false;
      const query = transport.query as Partial<Pick<typeof transport.query, 'applyFlagSettings'>>;
      if (typeof query.applyFlagSettings !== 'function') return false;
      try {
        await withDeadline(query.applyFlagSettings.call(transport.query, { ultracode: enabled }), SDK_CONTROL_TIMEOUT_MS,
          'Claude Ultracode change timed out');
        if (this.s.transport !== transport) return false;
        this.native = enabled;
        return true;
      } catch (error) {
        if (this.s.transport === transport) this.native = null;
        this.s.host.observability.log('warn', 'chat', 'claude ultracode could not be applied; the next turn retries', {
          nodeId: this.s.nodeId, enabled, error: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
    });
    this.op = run.then(() => undefined);
    return run;
  }

  /** Apply the wanted choice in the background, then read what took effect. */
  sync(transport: ClaudeSdkTransport): void {
    if (this.native === this.wanted) return;
    void this.apply(this.wanted).then((applied) => {
      if (applied) void this.refreshReport(transport);
    });
  }

  /**
   * What the CLI reports of Ultracode (get_settings `applied`): in effect only
   * when requested, with workflows enabled and a model that supports it. The
   * SDK implements getSettings without declaring it. The response carries
   * every settings source (env, hooks): read `applied` and log none of it.
   */
  async refreshReport(transport: ClaudeSdkTransport): Promise<void> {
    if (!this.supported()) return;
    const query = transport.query as unknown as { getSettings?: () => Promise<unknown> };
    if (typeof query.getSettings !== 'function') return;
    let applied: Record<string, unknown> | null;
    try {
      applied = asRecord(asRecord(await withDeadline(query.getSettings.call(transport.query), SDK_CONTROL_TIMEOUT_MS,
        'Claude settings read timed out'))?.applied);
    } catch (error) {
      this.s.host.observability.log('debug', 'chat', 'claude ultracode state could not be read', {
        nodeId: this.s.nodeId, error: error instanceof Error ? error.name : 'unknown',
      });
      return;
    }
    if (this.s.transport !== transport || !applied || typeof applied.ultracodeAvailable !== 'boolean') return;
    const next = { active: applied.ultracode === true, available: applied.ultracodeAvailable };
    const previous = this.reported;
    if (previous?.active === next.active && previous.available === next.available) return;
    this.reported = next;
    this.s.publishSessionState();
  }

  /**
   * The chat's Ultracode choice changed (the host has saved it): apply it to
   * the live process now, so a self-turn before the next message (a workflow
   * completing) already runs under it. Without a process the next spawn reads it.
   */
  async set(enabled: boolean): Promise<void> {
    if (!this.supported()) {
      if (!enabled) return;
      throw new Error('Ultracode is available only in Claude chats without a custom agent or tool profile');
    }
    if (this.s.state === 'disposed') return;
    if (this.wanted !== enabled) {
      this.wanted = enabled;
      this.s.publishSessionState();
    }
    // Outside a turn, so the caller (the toggle) gets what took effect.
    const transport = this.s.transport;
    if (transport && this.s.state !== 'crashed' && await this.apply(enabled)) await this.refreshReport(transport);
  }

}
