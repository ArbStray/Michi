import type { BackendConnectionSummary, BackendConnectionTransport, CrossMachineSettings, PeerReachability, RemoteConnectionDiagnostic } from 'michi-shared';
import { API_BASE_URL } from '../../config/env';
import { streamRemoteOperation } from './remoteOperation';
import { sendWithUiToken } from './uiToken';

export async function getCrossMachineSettings(): Promise<CrossMachineSettings> {
  const response = await fetch(`${API_BASE_URL}/cross-machine-settings`);
  if (!response.ok) throw new Error('Couldn’t read cross-machine request settings.');
  return response.json();
}

export async function updateCrossMachineSettings(settings: CrossMachineSettings): Promise<CrossMachineSettings> {
  const response = await sendWithUiToken(headers => fetch(`${API_BASE_URL}/cross-machine-settings`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(settings),
  }));
  if (!response.ok) throw new Error('Couldn’t save cross-machine request settings.');
  return response.json();
}

export interface BackendConnectionInput {
  id?: string;
  name: string;
  transport: BackendConnectionTransport;
  apiUrl?: string;
  sshHost?: string;
  sshUser?: string;
  sshPort?: number | null;
  remotePort?: number | null;
  token?: string;
}

export async function listBackendConnections(): Promise<BackendConnectionSummary[]> {
  const res = await fetch(`${API_BASE_URL}/backend-connections`);
  if (!res.ok) throw new Error(`listBackendConnections failed: ${res.status}`);
  const body = await res.json();
  return Array.isArray(body.connections) ? body.connections : [];
}

/** Whether this machine's tools can read that one (backend services/crossMachine/peerClient.ts). */
export async function fetchPeerReachability(id: string): Promise<PeerReachability> {
  const res = await fetch(`${API_BASE_URL}/backend-connections/${encodeURIComponent(id)}/peer`);
  if (!res.ok) throw new Error(`fetchPeerReachability failed: ${res.status}`);
  return res.json() as Promise<PeerReachability>;
}

export async function testBackendConnection(
  input: BackendConnectionInput,
): Promise<{ ok: boolean; apiUrl?: string; serverId?: string; error?: string }> {
  const res = await fetch(`${API_BASE_URL}/backend-connections/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = await res.json().catch(() => ({ ok: false, error: `status ${res.status}` }));
  return body;
}

export async function saveBackendConnection(input: BackendConnectionInput): Promise<BackendConnectionSummary> {
  const res = await fetch(`${API_BASE_URL}/backend-connections`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = await res.json().catch(() => ({ error: `status ${res.status}` }));
  if (!res.ok) throw new Error(body.error || `saveBackendConnection failed: ${res.status}`);
  return body.connection;
}

export async function deleteBackendConnection(id: string): Promise<void> {
  const res = await fetch(`${API_BASE_URL}/backend-connections/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: `status ${res.status}` }));
    throw new Error(body.error || `deleteBackendConnection failed: ${res.status}`);
  }
}

/**
 * Turns Sync settings on or off for a machine. Turning it on says whose
 * settings both machines keep: `this` machine's or the `remote`'s. Throws the
 * reason when the machine could not take part (unreachable, an older Michi).
 */
export async function setBackendConnectionSettingsSync(
  id: string,
  change: { enabled: true; source: 'this' | 'remote' } | { enabled: false },
): Promise<BackendConnectionSummary> {
  const res = await fetch(`${API_BASE_URL}/backend-connections/${encodeURIComponent(id)}/settings-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(change),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof body.error === 'string' ? body.error : 'Couldn’t change settings sync.');
  return body.connection;
}

export type RemoteSetupResult =
  | { kind: 'install_required'; host: string }
  | { kind: 'connected'; connection: BackendConnectionSummary; home: string; runtimes: string[]; runtimeWarnings?: string[]; diagnostic?: RemoteConnectionDiagnostic };

export { RemoteConnectionFailure, fetchRemoteDiagnostic } from './remoteOperation';

export async function connectRemoteDesktop(
  host: string, install: boolean, onProgress: (message: string) => void, signal?: AbortSignal,
  onStage?: (stage: string) => void,
): Promise<RemoteSetupResult> {
  return streamRemoteOperation('connect-ssh', { host, install }, host, onProgress, signal, onStage);
}

export interface RemoteDirectory {
  path: string; parent: string | null; entries: { name: string; path: string; kind?: 'directory' | 'file' }[];
}

export async function browseRemoteDirectory(connectionId: string, path = '~', signal?: AbortSignal): Promise<RemoteDirectory> {
  const response = await fetch(`${API_BASE_URL}/backend-connections/${encodeURIComponent(connectionId)}/directories?path=${encodeURIComponent(path)}`, { signal });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || 'Could not read the remote folder.');
  return body;
}

/** Browser fallback for the local workspace tree; the local-control route rejects unrelated origins. */
export async function browseLocalFileDirectory(path: string, signal?: AbortSignal): Promise<RemoteDirectory> {
  const response = await fetch(`${API_BASE_URL}/backend-connections/local/directories?path=${encodeURIComponent(path)}&files=1`, { signal });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || 'Could not read the workspace folder.');
  return body;
}
