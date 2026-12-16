import { useSyncExternalStore } from 'react';

/**
 * Connections whose store holds only the first screen of their structure
 * (fetchFirstScreenWorkspacesMeta): every workspace, but only each one's
 * recent threads. Between that first paint and the full read that follows it
 * (useStructureSync), a workspace, thread or node the store lacks may just not
 * be loaded yet: a surface that would call it gone (prune it, say "not found",
 * show no results) waits or says it is still loading.
 */
const partial = new Set<string>();
let snapshot: readonly string[] = [];
const listeners = new Set<() => void>();

function publish(): void {
  snapshot = [...partial];
  for (const listener of listeners) listener();
}

/**
 * True when `workspaces` (a fetchAllWorkspacesMeta read with `firstScreen`)
 * is only the first screen of its connection: the backend left trees out.
 */
export function isFirstScreenSnapshot(workspaces: readonly unknown[]): boolean {
  return workspaces.some((workspace) => (workspace as { firstScreen?: unknown } | null)?.firstScreen === true);
}

export function markStructurePartial(connectionId: string): void {
  if (partial.has(connectionId)) return;
  partial.add(connectionId);
  publish();
}

/** A full read of the connection merged in: what the store lacks now, the backend lacks. */
export function markStructureComplete(connectionId: string): void {
  if (!partial.delete(connectionId)) return;
  publish();
}

/** The connections still showing a first screen only. */
export function partialStructureConnections(): readonly string[] {
  return snapshot;
}

/** True when `connectionId` (every connection, when left out) holds its whole structure. */
export function isStructureComplete(connectionId?: string): boolean {
  return connectionId === undefined ? partial.size === 0 : !partial.has(connectionId);
}

export function subscribeStructureCompleteness(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** {@link isStructureComplete}, re-rendering when it changes. */
export function useStructureComplete(connectionId?: string): boolean {
  return useSyncExternalStore(
    subscribeStructureCompleteness,
    () => isStructureComplete(connectionId),
    () => isStructureComplete(connectionId),
  );
}

/** How long a request for a not-yet-loaded thread waits for its connection's full read. */
export const STRUCTURE_WAIT_MS = 10_000;

/**
 * For an entity of `connectionId` the store lacks: false when the store is
 * whole (it is gone). Otherwise `retry` runs once the full read lands, if
 * that is within {@link STRUCTURE_WAIT_MS} (later, the person has moved on),
 * and the answer is true: the request is taken.
 */
export function revealWhenStructureLoads(connectionId: string, retry: () => void): boolean {
  if (isStructureComplete(connectionId)) return false;
  let stopWaiting = () => {};
  const timer = setTimeout(() => stopWaiting(), STRUCTURE_WAIT_MS);
  stopWaiting = subscribeStructureCompleteness(() => {
    if (!isStructureComplete(connectionId)) return;
    stopWaiting();
    clearTimeout(timer);
    retry();
  });
  return true;
}

/** @testonly Every connection complete again. */
export function resetStructureCompletenessForTests(): void {
  if (partial.size === 0) return;
  partial.clear();
  publish();
}
