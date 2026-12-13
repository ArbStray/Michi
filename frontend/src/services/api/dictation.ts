import type { DictationEvent, DictationLanguage, DictationStartRequest, DictationStartResponse, DictationStatus } from 'michi-shared';
import { backendApiBase } from '../../config/backendConnections';
import { getElectron } from '../../lib/electronBridge';
import { backendFetch } from './backendRequest';
import { responseError } from './httpError';
import { readSseStream } from './sseParser';
import { fetchStream } from './streamTransport';

async function request(url: string, options?: RequestInit) {
  const response = await backendFetch(url, options, { mapPayload: false });
  if (!response.ok) throw await responseError(response, 'Dictation');
  return response;
}
const statuses = new Map<string, Promise<DictationStatus>>();
export function forgetDictationStatus(base: string) { statuses.delete(base); }
export function dictationStatus(base: string): Promise<DictationStatus> {
  let status = statuses.get(base);
  if (!status) {
    status = request(`${base}/dictation/status`).then(response => response.json() as Promise<DictationStatus>);
    statuses.set(base, status);
    void status.catch(() => forgetDictationStatus(base));
  }
  return status;
}
/**
 * Which backend relays a composer's dictation. The desktop app uses its own
 * backend, so audio goes from this machine to Kiro with this machine's
 * kiro-cli sign-in instead of crossing to a remote workspace's backend and
 * back (owner, 2026-12-02). Without a usable sign-in here it falls back to the
 * workspace's backend, which is also the only one a browser or phone has.
 */
export async function dictationRelay(workspaceBase: string): Promise<{ base: string; status: DictationStatus }> {
  const local = backendApiBase();
  if (getElectron() && workspaceBase !== local) {
    const status = await dictationStatus(local).catch(() => null);
    if (status && (status.available || status.code === 'not_enabled')) return { base: local, status };
  }
  return { base: workspaceBase, status: await dictationStatus(workspaceBase) };
}
export async function startDictation(base: string, language: DictationLanguage): Promise<string> {
  const body: DictationStartRequest = { language };
  const response = await request(`${base}/dictation`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const { id }: DictationStartResponse = await response.json();
  return `${base}/dictation/${encodeURIComponent(id)}`;
}
export async function uploadAudio(url: string, seq: number, frame: ArrayBuffer, signal: AbortSignal) {
  const pcm = btoa(String.fromCharCode(...new Uint8Array(frame)));
  await request(`${url}/audio`, { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ seq, pcm }) });
}
export function endDictation(url: string, signal: AbortSignal) { return request(`${url}/end`, { method: 'POST', signal }); }
export function cancelDictation(url: string) { return request(url, { method: 'DELETE' }); }
export async function readDictation(url: string, signal: AbortSignal, receive: (event: DictationEvent) => void) {
  const response = await fetchStream(`${url}/stream`, { signal }, { mapPayload: false });
  if (!response.ok) throw await responseError(response, 'Dictation');
  if (!response.body) throw new Error('Missing dictation stream');
  await readSseStream(response.body.getReader(), (_, data) => receive(JSON.parse(data)), { shouldStop: () => signal.aborted });
}
