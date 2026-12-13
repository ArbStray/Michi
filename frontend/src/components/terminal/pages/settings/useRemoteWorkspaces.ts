import { useCallback, useEffect, useRef, useState } from 'react';
import { redactRemoteLog } from 'michi-shared';
import { fetchRemoteWorkspaces, type RemoteWorkspaceSummary } from '../../../../services/api/remoteWorkspaces';
import { commitResourceRead, failResourceRead, readResource, startResourceRead } from '../../../../state/pages/resourceCache';
import { useSettingsResourceKey } from './useSettingsResourceKey';

export type RemoteWorkspacesState =
  | { status: 'loading' }
  | { status: 'ready'; workspaces: RemoteWorkspaceSummary[]; refreshing?: boolean }
  | { status: 'error'; message: string };

/** The list the machine last answered in this window; none once a later read of it failed. */
function lastAnswer(key: string): RemoteWorkspacesState {
  const last = readResource<RemoteWorkspaceSummary[]>(key);
  return last.data !== null && !last.stale ? { status: 'ready', workspaces: last.data } : { status: 'loading' };
}

/**
 * A machine's workspaces, read from the remote on every mount. A reopened
 * Machines page shows the list the machine last answered (resourceCache, as
 * useCachedRead keeps the other Settings pages' reads) while that read is on
 * its way, without saying so (TR-30). `refresh` is a read someone asked for:
 * it marks the list `refreshing`, or starts over after a failure. `revision`
 * names the connection as saved, so an edited one has no last answer.
 */
export function useRemoteWorkspaces(connectionId: string, revision: string) {
  const key = useSettingsResourceKey('remote-workspaces', connectionId, revision);
  const [state, setState] = useState<RemoteWorkspacesState>(() => lastAnswer(key));
  const request = useRef<AbortController | null>(null);
  const machine = useRef(key);
  const read = useCallback(async (asked: boolean) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const sameMachine = machine.current === key;
    machine.current = key;
    const generation = startResourceRead(key);
    setState(previous => !sameMachine ? lastAnswer(key)
      : previous.status !== 'ready' ? { status: 'loading' }
        : asked ? { ...previous, refreshing: true } : previous);
    try {
      const workspaces = await fetchRemoteWorkspaces(connectionId, controller.signal);
      if (controller.signal.aborted) return;
      commitResourceRead(key, generation, workspaces);
      setState({ status: 'ready', workspaces });
      return workspaces;
    } catch (error) {
      if (!controller.signal.aborted) {
        failResourceRead(key, generation, error);
        setState({ status: 'error', message: redactRemoteLog(error instanceof Error ? error.message : String(error)) });
      }
    }
  }, [connectionId, key]);

  useEffect(() => {
    void read(false);
    return () => request.current?.abort();
  }, [read]);

  const refresh = useCallback(() => read(true), [read]);
  return { state, refresh };
}
