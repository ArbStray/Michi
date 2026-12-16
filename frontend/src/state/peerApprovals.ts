import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { PeerApprovalDto } from 'michi-shared';
import { backendApiBase } from '../config/backendConnections';
import { backendConnectionUnavailable } from '../config/backendConnectionState';
import { backendFetch } from '../services/api/backendRequest';

/**
 * What another machine asks to create on a backend this window
 * talks to (backend routes/peer.ts /peer-approvals). These requests
 * join the Needs you queue (AskUserNotice) as approvals, answered with Deny or
 * Allow once; Today lists the local backend's from its michi source.
 *
 * Read every POLL_MS while the window is shown, when it comes back into view,
 * and after an answer. A backend without the route (an older Michi) has none.
 */

const POLL_MS = 20_000;

export interface PeerApprovalWait {
  key: string;
  /** The backend that asks this window's user: its connection. */
  connectionId: string;
  approval: PeerApprovalDto;
}

const NONE: readonly PeerApprovalWait[] = [];
let byConnection = new Map<string, readonly PeerApprovalWait[]>();
let all: readonly PeerApprovalWait[] = NONE;
const listeners = new Set<() => void>();

export const peerApprovalKey = (connectionId: string, id: string) => `peer:${connectionId}:${id}`;

function publish(next: Map<string, readonly PeerApprovalWait[]>): void {
  byConnection = next;
  const flat = [...next.values()].flat();
  all = flat.length > 0 ? flat : NONE;
  listeners.forEach((listener) => listener());
}

function setConnection(connectionId: string, waits: readonly PeerApprovalWait[]): void {
  const was = byConnection.get(connectionId) ?? NONE;
  if (was.length === waits.length && was.every((wait, i) => wait.key === waits[i].key)) return;
  const next = new Map(byConnection);
  if (waits.length > 0) next.set(connectionId, waits); else next.delete(connectionId);
  publish(next);
}

function parseApproval(value: unknown): PeerApprovalDto | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const text = (key: string) => (typeof row[key] === 'string' ? row[key] as string : '');
  if (!text('id') || typeof row.createdAt !== 'number') return null;
  return {
    id: text('id'), machineName: text('machineName'), fromMachine: text('fromMachine'), fromTitle: text('fromTitle'),
    workspaceName: text('workspaceName'), title: text('title'), text: text('text'),
    ...(row.kind === 'thread' || row.kind === 'agent_run' || row.kind === 'scheduled_job' ? { kind: row.kind } : {}),
    ...(typeof row.lead === 'string' ? { lead: row.lead } : {}),
    ...(Array.isArray(row.traits) && row.traits.every((trait) => typeof trait === 'string') ? { traits: row.traits as string[] } : {}),
    runtimeLabel: text('runtimeLabel'), permissionLabel: text('permissionLabel'), createdAt: row.createdAt,
  };
}

/** Reads one backend's approvals. Errors keep what it had: a blip never empties the queue. */
export async function refreshPeerApprovals(connectionId: string): Promise<void> {
  if (backendConnectionUnavailable(connectionId)) return;
  try {
    const res = await backendFetch(`${backendApiBase(connectionId)}/peer-approvals`, { cache: 'no-store' }, { mapPayload: false });
    if (res.status === 404) { setConnection(connectionId, NONE); return; }
    if (!res.ok) return;
    const body = await res.json() as { approvals?: unknown };
    if (!Array.isArray(body?.approvals)) return;
    const waits = body.approvals.map(parseApproval).filter((approval): approval is PeerApprovalDto => approval !== null)
      .map((approval) => ({ key: peerApprovalKey(connectionId, approval.id), connectionId, approval }));
    setConnection(connectionId, waits);
  } catch {
    // Unreachable for now: the next read tries again.
  }
}

/**
 * Answers one: 'allow' or 'deny' (RUN_PERMISSION_OPTIONS' ids). One answered
 * already (here or in another window) leaves the queue too.
 */
export async function answerPeerApproval(wait: PeerApprovalWait, optionId: string): Promise<void> {
  const decision = optionId === 'allow' ? 'allow' : 'deny';
  const res = await backendFetch(`${backendApiBase(wait.connectionId)}/peer-approvals/${encodeURIComponent(wait.approval.id)}/decision`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ decision }),
  }, { mapPayload: false });
  if (!res.ok && res.status !== 404 && res.status !== 409) throw new Error(`The answer was not recorded (HTTP ${res.status})`);
  setConnection(wait.connectionId, (byConnection.get(wait.connectionId) ?? NONE).filter((item) => item.key !== wait.key));
  void refreshPeerApprovals(wait.connectionId);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The approvals of these backends, kept read while the window is shown. */
export function usePeerApprovals(connectionIds: readonly string[]): readonly PeerApprovalWait[] {
  const ids = connectionIds.join('\n');
  useEffect(() => {
    const list = ids ? ids.split('\n') : [];
    const read = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      for (const id of list) void refreshPeerApprovals(id);
    };
    read();
    const timer = setInterval(read, POLL_MS);
    const onShown = () => { if (document.visibilityState !== 'hidden') read(); };
    window.addEventListener('focus', read);
    document.addEventListener('visibilitychange', onShown);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', read);
      document.removeEventListener('visibilitychange', onShown);
    };
  }, [ids]);
  const snapshot = useSyncExternalStore(subscribe, () => all, () => NONE);
  return useMemo(() => {
    const wanted = new Set(ids ? ids.split('\n') : []);
    const shown = snapshot.filter((wait) => wanted.has(wait.connectionId));
    return shown.length === snapshot.length ? snapshot : shown;
  }, [snapshot, ids]);
}

// ── Today's row opens the card ─────────────────────────────────────────────

const focusListeners = new Set<(approvalId: string) => void>();

/** Today's row for a peer approval (facts.peerApproval): the corner card brings it to the front. */
export function showPeerApproval(approvalId: string): void {
  focusListeners.forEach((listener) => listener(approvalId));
}

export function onShowPeerApproval(listener: (approvalId: string) => void): () => void {
  focusListeners.add(listener);
  return () => { focusListeners.delete(listener); };
}

/** @testonly */
export function resetPeerApprovalsForTest(): void {
  publish(new Map());
}
