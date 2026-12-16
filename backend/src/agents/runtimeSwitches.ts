import type { ServerPrefKey } from 'michi-shared';
import type { AgentRuntime } from './types';
import { getRuntime, registerRuntime, unregisterRuntime } from './registry';
import { dropSession, listLiveSessions, peekLiveSession } from './sessionRegistry';
import { log } from '../services/logger';

/** A runtime a Settings switch turns on (RuntimeFactory.optInPref). */
export interface SwitchedRuntime {
  id: string;
  pref: ServerPrefKey;
  /** A new instance, each time the switch turns it on. */
  create(): AgentRuntime;
}

export interface RuntimeSwitches {
  /**
   * Registers a new instance of each runtime whose pref is true and
   * unregisters each one whose pref is not, at once: no picker lists it and
   * no session opens or resumes on it. The promise settles once those have
   * released their live sessions and shut down, which stops their processes.
   */
  apply(prefs: Record<string, unknown> | null): Promise<void>;
}

/**
 * Releases a runtime's live sessions (the registry's, which an unregistered
 * runtime no longer serves) and shuts it down, which stops its processes.
 * Used once the runtime is unregistered: a Settings switch turned it off,
 * or the user removed an ACP Registry agent.
 */
export async function stopRuntime(runtime: AgentRuntime): Promise<void> {
  const live = listLiveSessions().filter(({ session }) => session.runtimeId === runtime.id);
  for (const { session, owner } of live) {
    try {
      await runtime.releaseSession(session.id, owner);
    } catch (error) {
      log.warn('chat', 'session release failed while switching a runtime off', { id: runtime.id, nodeId: session.id, error: error instanceof Error ? error.message : String(error) });
    }
    if (peekLiveSession(session.id) === session) dropSession(session.id);
  }
  await runtime.shutdown().catch((error: unknown) => {
    log.warn('chat', 'shutdown failed while switching a runtime off', { id: runtime.id, error: error instanceof Error ? error.message : String(error) });
  });
  log.info('chat', 'runtime switched off', { id: runtime.id, sessions: live.length });
}

export function createRuntimeSwitches(runtimes: readonly SwitchedRuntime[]): RuntimeSwitches {
  return {
    apply(prefs) {
      const stopping: Promise<void>[] = [];
      for (const entry of runtimes) {
        const on = prefs?.[entry.pref] === true;
        const registered = getRuntime(entry.id);
        if (on && !registered) {
          registerRuntime(entry.create());
          log.info('chat', 'runtime switched on', { id: entry.id });
        } else if (!on && registered) {
          unregisterRuntime(entry.id);
          stopping.push(stopRuntime(registered));
        }
      }
      return Promise.all(stopping).then(() => undefined);
    },
  };
}
