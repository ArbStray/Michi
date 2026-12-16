import { fetchPeerReachability } from '../../services/api/backendConnections';
import { isLocalConnectionId } from '../../config/backendIdentity';

/**
 * Which remote connections this machine's assistant can read (the backend's handshake,
 * GET /backend-connections/:id/peer): the On screen line offers a readable reference to a
 * remote thread only for a connection that said ready. Kept briefly, so a machine that goes
 * away or comes back is asked again; a probe still running counts as not readable.
 */
const TTL_MS = 30_000;
const known = new Map<string, { name: string | null; at: number }>();
const pending = new Map<string, Promise<void>>();

/** The connection's name when its machine said it can be read, else null. */
export function readableRemoteMachine(connectionId: string): string | null {
  return known.get(connectionId)?.name ?? null;
}

/** Ask the backend about a remote connection, unless it answered within TTL_MS or is being asked. */
export function probeRemoteReads(connectionId: string, now = Date.now()): Promise<void> {
  if (isLocalConnectionId(connectionId)) return Promise.resolve();
  const entry = known.get(connectionId);
  if (entry && now - entry.at < TTL_MS) return Promise.resolve();
  const running = pending.get(connectionId);
  if (running) return running;
  const probe = fetchPeerReachability(connectionId)
    .then((reach) => { known.set(connectionId, { name: reach.status === 'ready' ? reach.name : null, at: Date.now() }); })
    .catch(() => { known.set(connectionId, { name: null, at: Date.now() }); })
    .finally(() => { pending.delete(connectionId); });
  pending.set(connectionId, probe);
  return probe;
}

/**
 * Forgets every answer and probe.
 * @testonly
 */
export function resetRemoteReadsForTests(): void {
  known.clear();
  pending.clear();
}
