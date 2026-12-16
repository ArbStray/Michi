import { useEffect, useMemo, useState } from 'react';
import type { ThreadCardItem } from 'michi-shared';
import { THREAD_STATE_LIMITS } from 'michi-shared';
import { remoteEntityIdentity, serverEntityId } from '../../../config/backendIdentity';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../../config/backendConnections';
import { fetchThreadStates } from '../../../services/api/spacesHome';
import { isResourceReadInFlight, loadResource, pollResource, readResource, resourceKey, subscribeResource } from '../../../state/pages/resourceCache';

/** How often an open, visible task board re-reads its conversations; focusing the window reads them too. */
const REFRESH_MS = 60_000;
const NONE: ReadonlyMap<string, ThreadCardItem> = new Map();

export interface ThreadStates {
  /** Keyed by the ids the cells hold. */
  byNode: ReadonlyMap<string, ThreadCardItem>;
  loaded: boolean;
  failed: boolean;
}

interface Answer {
  /** The id sets (and connections) this answer was read for. */
  key: string;
  byNode: ReadonlyMap<string, ThreadCardItem>;
  failed: boolean;
}

/** The connection a card was read from: its workspace id names a remote one. */
const cardConnection = (item: ThreadCardItem) => remoteEntityIdentity(item.workspaceId)?.connectionId ?? LOCAL_BACKEND_CONNECTION_ID;

/**
 * Where the named conversations stand now, read in as many requests as the
 * endpoint's id limit needs. `loaded` is true only once every id of the current
 * set has been read; after the set changes the previous answer stays in
 * `byNode` for display, but nothing is called gone on its strength. A failed
 * read keeps the last answer.
 */
export function useThreadStates(connectionId: string, nodeIds: readonly string[], enabled = true): ThreadStates {
  const byConnection = useMemo(() => new Map([[connectionId, nodeIds]]), [connectionId, nodeIds]);
  return useThreadStatesAcross(byConnection, enabled);
}

/**
 * useThreadStates over several connections at once (All tasks): each
 * connection's ids, as its cells hold them, read from that connection. A
 * connection whose read fails keeps what it said before.
 */
export function useThreadStatesAcross(nodeIdsByConnection: ReadonlyMap<string, readonly string[]>, enabled = true): ThreadStates {
  const key = useMemo(() => JSON.stringify([...nodeIdsByConnection]
    .map(([connection, ids]) => [connection, [...new Set(ids)].sort()] as const)
    .filter(([, ids]) => ids.length > 0)
    .sort(([a], [b]) => a.localeCompare(b))), [nodeIdsByConnection]);
  const [state, setState] = useState<Answer>({ key: '', byNode: NONE, failed: false });
  useEffect(() => {
    if (!enabled) return undefined;
    const sets = JSON.parse(key) as Array<[string, string[]]>;
    if (!sets.length) {
      setState({ key, byNode: NONE, failed: false });
      return undefined;
    }
    const sources = sets.map(([connection, ids]) => ({
      connection, ids, resource: resourceKey('thread-states', connection, JSON.stringify(ids)),
    }));
    const update = () => {
      if (sources.some(({ resource }) => isResourceReadInFlight(resource))) return;
      const snapshots = sources.map(({ resource }) => readResource<ReadonlyMap<string, ThreadCardItem>>(resource));
      if (snapshots.some((snapshot) => snapshot.status === 'loading')) return;
      const failed = new Set(sources.filter((_, index) => snapshots[index].error !== null).map(({ connection }) => connection));
      setState((current) => ({
        key: failed.size === 0 ? key : current.key,
        byNode: new Map([
          ...[...current.byNode].filter(([, item]) => failed.has(cardConnection(item))),
          ...snapshots.flatMap((snapshot) => snapshot.error === null ? [...(snapshot.data ?? NONE)] : []),
        ]),
        failed: failed.size > 0,
      }));
    };
    const stopPolling = sources.map(({ connection, ids, resource }) => {
      const load = (dedupe = false) => {
        void loadResource(resource, async (signal) => {
          const batches: string[][] = [];
          for (let at = 0; at < ids.length; at += THREAD_STATE_LIMITS.nodeIds) batches.push(ids.slice(at, at + THREAD_STATE_LIMITS.nodeIds));
          const answers = await Promise.all(batches.map((batch) => fetchThreadStates(connection, { nodeIds: batch, signal })));
          return new Map(answers.flat().map((item) => [serverEntityId(item.nodeId, connection), item]));
        }, undefined, { dedupe });
      };
      load(true);
      return pollResource(resource, REFRESH_MS, load);
    });
    const unsubscribe = sources.map(({ resource }) => subscribeResource(resource, update));
    return () => {
      unsubscribe.forEach((stop) => stop());
      stopPolling.forEach((stop) => stop());
    };
  }, [enabled, key]);
  return useMemo(() => ({ byNode: state.byNode, loaded: state.key === key, failed: state.failed }), [state, key]);
}
