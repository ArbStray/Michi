/**
 * The caller side of cross-machine reads: reaching another machine through its saved
 * connection (services/backendConnections.ts) the way the renderer's proxy does
 * (routes/backendConnections.ts): the SSH tunnel manager's forward or the direct URL, and the
 * connection's own bearer token. No other port, no other credential. The connection's
 * parameters and token stay here; a tool names a machine only by its connection.
 *
 * Every read begins with the handshake (GET /peer/v1/capabilities), which tells apart:
 *  - unreachable: no answer, an error status, or a refused credential;
 *  - unsupported: a Michi that answered but has no such reads (an older version);
 *  - machine_changed: the connection now reaches another machine than the one it reached
 *    first (its id is recorded on the connection; an edit of the connection forgets it);
 *  - ready, and then a read that ran and found nothing is the target's own `not_found`.
 */

import {
  PEER_PROTOCOL_VERSION, isPeerOperation,
  type PeerCapabilitiesV1, type PeerOperation, type PeerReachability, type PeerReadOperation, type PeerReadResponseV1,
} from 'michi-shared';
import {
  getProxyBackendConnection, listBackendConnections, recordBackendConnectionMachine, type BackendConnectionRecord,
} from '../backendConnections';
import { sshTunnelManager } from '../sshTunnelManager';
import { remoteAccessEnabled } from '../remoteAccess';
import { VIA_HEADER } from '../accessLog';

interface PeerClientDeps {
  tunnel: { apiUrl(connection: BackendConnectionRecord): Promise<string>; noteTraffic?(connectionId: string, apiUrl: string): void };
  /** Starting a tunnel and the handshake, together. */
  handshakeTimeoutMs: number;
  readTimeoutMs: number;
}

const defaults: PeerClientDeps = { tunnel: sshTunnelManager, handshakeTimeoutMs: 15_000, readTimeoutMs: 20_000 };
let deps: PeerClientDeps = defaults;

/**
 * Tests swap the tunnel and the deadlines; undefined restores the defaults.
 * @testonly
 */
export function configurePeerClient(next?: Partial<PeerClientDeps>): void {
  deps = next ? { ...defaults, ...next } : defaults;
  ready.clear();
}

/**
 * Whether this backend reads other machines: it holds the saved connections (the desktop
 * gateway, as routes/backendConnections.ts is mounted), and is no cloud backend, whose
 * accounts must not reach the operator's machines.
 */
export function crossMachineEnabled(): boolean {
  return !remoteAccessEnabled() && process.env.MICHI_CLOUD !== '1';
}

/** The saved connections, by name, as a tool lists the machines it may name. */
export function savedMachines(): Array<{ connectionId: string; name: string }> {
  return listBackendConnections().map((connection) => ({ connectionId: connection.id, name: connection.name }));
}

/** A saved connection by its id, or by its name when exactly one has it (any case). */
export function findMachine(selector: string): { connectionId: string; name: string } | null {
  const value = selector.trim();
  const machines = savedMachines();
  const byId = machines.find((machine) => machine.connectionId === value);
  if (byId) return byId;
  const byName = machines.filter((machine) => machine.name.trim().toLowerCase() === value.toLowerCase());
  return byName.length === 1 ? byName[0] : null;
}

const READY_TTL_MS = 30_000;
/** A handshake that succeeded, per connection revision, for READY_TTL_MS. Failures are never kept. */
const ready = new Map<string, { at: number; revision: number; apiUrl: string; reach: Extract<PeerReachability, { status: 'ready' }> }>();

function failed(connection: { id: string; name: string }, status: 'unsupported' | 'unreachable' | 'machine_changed', reason: string): PeerReachability {
  ready.delete(connection.id);
  return { status, connectionId: connection.id, name: connection.name, reason };
}

function headers(connection: BackendConnectionRecord, json = false): Record<string, string> {
  return {
    Accept: 'application/json',
    [VIA_HEADER]: 'desktop-peer',
    ...(json ? { 'Content-Type': 'application/json' } : {}),
    ...(connection.token ? { Authorization: `Bearer ${connection.token}` } : {}),
  };
}

function withDeadline<T>(promise: Promise<T>, ms: number, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out')), ms);
    const abort = () => reject(signal.reason instanceof Error ? signal.reason : new Error('timed out'));
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => { clearTimeout(timer); signal.removeEventListener('abort', abort); });
  });
}

function isCapabilities(value: unknown): value is PeerCapabilitiesV1 {
  const body = value as Partial<PeerCapabilitiesV1> | null;
  return !!body && typeof body.protocol === 'number' && typeof body.machineId === 'string' && body.machineId.length > 0
    && typeof body.machineName === 'string' && Array.isArray(body.operations);
}

function networkReason(error: unknown): string {
  const err = error as { message?: string; cause?: { code?: string; message?: string } };
  return err?.cause?.code ?? err?.cause?.message ?? err?.message ?? 'no answer';
}

/** The handshake with one saved connection. */
export async function reachMachine(connectionId: string): Promise<PeerReachability> {
  const connection = await getProxyBackendConnection(connectionId);
  if (!connection) return { status: 'unreachable', connectionId, name: connectionId, reason: 'no saved connection has this id' };
  const cached = ready.get(connection.id);
  if (cached && cached.revision === connection.updatedAt && Date.now() - cached.at < READY_TTL_MS) return cached.reach;

  const deadline = AbortSignal.timeout(deps.handshakeTimeoutMs);
  let apiUrl: string;
  let response: Response;
  try {
    apiUrl = await withDeadline(deps.tunnel.apiUrl(connection), deps.handshakeTimeoutMs, deadline);
    response = await fetch(`${apiUrl}/peer/v1/capabilities`, { headers: headers(connection), signal: deadline });
  } catch (error) {
    return failed(connection, 'unreachable', networkReason(error));
  }
  const body = await response.json().catch(() => null) as unknown;
  if (response.status === 401 || response.status === 403) return failed(connection, 'unreachable', `it refused this machine's saved credential (HTTP ${response.status})`);
  // An older Michi has no such route; any other answer that is not a handshake is one too.
  if (response.status === 404 || response.status === 405 || (response.ok && !isCapabilities(body))) {
    return failed(connection, 'unsupported', 'its Michi version cannot be read from another machine');
  }
  if (!response.ok || !isCapabilities(body)) return failed(connection, 'unreachable', `HTTP ${response.status}`);
  if (body.protocol < PEER_PROTOCOL_VERSION) return failed(connection, 'unsupported', 'its Michi version cannot be read from another machine');
  deps.tunnel.noteTraffic?.(connection.id, apiUrl);

  const recorded = connection.machineId ?? recordBackendConnectionMachine(connection.id, connection.updatedAt, body.machineId);
  if (recorded && recorded !== body.machineId) {
    return failed(connection, 'machine_changed', 'the saved connection now reaches a different machine than before');
  }
  const reach: Extract<PeerReachability, { status: 'ready' }> = {
    status: 'ready', connectionId: connection.id, name: connection.name, machineId: body.machineId,
    machineName: body.machineName, operations: body.operations.filter(isPeerOperation),
    ...(body.runAccessTiers === true ? { runAccessTiers: true as const } : {}),
  };
  ready.set(connection.id, { at: Date.now(), revision: connection.updatedAt, apiUrl, reach });
  return reach;
}

export type PeerReadOutcome =
  | { status: 'answered'; machine: Extract<PeerReachability, { status: 'ready' }>; response: PeerReadResponseV1 }
  | { status: 'failed'; machine: Exclude<PeerReachability, { status: 'ready' }> };

/** One read on a saved connection, after its handshake. */
export async function peerRead(connectionId: string, op: PeerReadOperation, args: Record<string, unknown>): Promise<PeerReadOutcome> {
  const reach = await reachMachine(connectionId);
  if (reach.status !== 'ready') return { status: 'failed', machine: reach };
  if (!reach.operations.includes(op)) {
    return { status: 'failed', machine: { status: 'unsupported', connectionId, name: reach.name, reason: `its Michi version has no ${op} for other machines` } };
  }
  const connection = await getProxyBackendConnection(connectionId);
  const apiUrl = ready.get(connectionId)?.apiUrl;
  if (!connection || !apiUrl) return { status: 'failed', machine: { status: 'unreachable', connectionId, name: reach.name, reason: 'the connection changed' } };
  let response: Response;
  try {
    response = await fetch(`${apiUrl}/peer/v1/read`, {
      method: 'POST', headers: headers(connection, true), signal: AbortSignal.timeout(deps.readTimeoutMs),
      body: JSON.stringify({ op, machineId: reach.machineId, callerConnectionId: connection.id, args }),
    });
  } catch (error) {
    return { status: 'failed', machine: failed(connection, 'unreachable', networkReason(error)) as Exclude<PeerReachability, { status: 'ready' }> };
  }
  const body = await response.json().catch(() => null) as (PeerReadResponseV1 & { error?: string; code?: string }) | null;
  if (response.status === 409 && body?.code === 'machine_mismatch') {
    return { status: 'failed', machine: failed(connection, 'machine_changed', 'the saved connection now reaches a different machine than before') as Exclude<PeerReachability, { status: 'ready' }> };
  }
  if (response.status === 404) return { status: 'failed', machine: failed(connection, 'unsupported', 'its Michi version cannot be read from another machine') as Exclude<PeerReachability, { status: 'ready' }> };
  if (response.status === 400) return { status: 'answered', machine: reach, response: { status: 'invalid', text: body?.error ?? 'invalid arguments' } };
  if (!response.ok || !body || typeof body.status !== 'string') {
    return { status: 'failed', machine: failed(connection, 'unreachable', body?.error ?? `HTTP ${response.status}`) as Exclude<PeerReachability, { status: 'ready' }> };
  }
  deps.tunnel.noteTraffic?.(connection.id, apiUrl);
  return { status: 'answered', machine: reach, response: body };
}

/**
 * A P1 call's outcome. `failed`: the handshake did not reach the machine (or it is an older
 * Michi), so nothing was sent. `lost`: the request went out and no answer came back, so it
 * is not known whether the target acted on it (a write is then asked about by its request id).
 * `rejected`: the target answered with an error status.
 */
export type PeerCallOutcome<T> =
  | { status: 'answered'; machine: Extract<PeerReachability, { status: 'ready' }>; body: T }
  | { status: 'failed'; machine: Exclude<PeerReachability, { status: 'ready' }> }
  | { status: 'lost'; machine: Extract<PeerReachability, { status: 'ready' }>; reason: string }
  | { status: 'rejected'; machine: Extract<PeerReachability, { status: 'ready' }>; httpStatus: number; error: string };

/** Errors that mean the request never left this machine: nothing reached the target. */
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);

/**
 * One P1 call (POST /peer/v1/<path>) on a saved connection, after its handshake, for a target
 * that lists `op`. The body gets the envelope (the machine meant, the caller's connection).
 */
export async function peerCall<T>(connectionId: string, op: PeerOperation, path: 'write' | 'request' | 'replies', body: Record<string, unknown>): Promise<PeerCallOutcome<T>> {
  const reach = await reachMachine(connectionId);
  if (reach.status !== 'ready') return { status: 'failed', machine: reach };
  if (!reach.operations.includes(op)) {
    return { status: 'failed', machine: { status: 'unsupported', connectionId, name: reach.name, reason: 'its Michi version takes no messages from other machines' } };
  }
  const connection = await getProxyBackendConnection(connectionId);
  const apiUrl = ready.get(connectionId)?.apiUrl;
  if (!connection || !apiUrl) return { status: 'failed', machine: { status: 'unreachable', connectionId, name: reach.name, reason: 'the connection changed' } };
  let response: Response;
  try {
    response = await fetch(`${apiUrl}/peer/v1/${path}`, {
      method: 'POST', headers: headers(connection, true), signal: AbortSignal.timeout(deps.readTimeoutMs),
      body: JSON.stringify({ ...body, machineId: reach.machineId, callerConnectionId: connection.id }),
    });
  } catch (error) {
    const reason = networkReason(error);
    ready.delete(connection.id);
    if (NOT_SENT.has(reason)) return { status: 'failed', machine: { status: 'unreachable', connectionId, name: reach.name, reason } };
    return { status: 'lost', machine: reach, reason };
  }
  const answer = await response.json().catch(() => null) as (T & { error?: string; code?: string }) | null;
  if (response.status === 409 && answer?.code === 'machine_mismatch') {
    return { status: 'failed', machine: failed(connection, 'machine_changed', 'the saved connection now reaches a different machine than before') as Exclude<PeerReachability, { status: 'ready' }> };
  }
  if (response.status >= 500 || !answer) {
    ready.delete(connection.id);
    return { status: 'lost', machine: reach, reason: answer?.error ?? `HTTP ${response.status}` };
  }
  if (!response.ok) return { status: 'rejected', machine: reach, httpStatus: response.status, error: answer.error ?? `HTTP ${response.status}` };
  deps.tunnel.noteTraffic?.(connection.id, apiUrl);
  return { status: 'answered', machine: reach, body: answer };
}
