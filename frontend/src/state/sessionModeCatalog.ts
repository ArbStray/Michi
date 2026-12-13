import type { AgentSessionState } from 'michi-shared';
import type { SessionMode } from '../services/api';

export function sessionSnapshotModes(state: AgentSessionState | undefined, paneRuntimeId?: string, catalogRuntimeId = paneRuntimeId): SessionMode[] | undefined {
  if (paneRuntimeId !== undefined && state?.runtimeId !== paneRuntimeId) return undefined;
  if (state?.runtimeId === 'kiro' && catalogRuntimeId === state.runtimeId && state.availableModes?.length === 0) return undefined;
  return state?.availableModes;
}

/**
 * The agents a pane lists. `paneRuntimeId` is the runtime the chat runs on:
 * a session snapshot of another runtime says nothing about it, and the loaded
 * catalog (`catalogRuntimeId`'s) is shown only for the runtime it belongs to.
 */
export function sessionModeCatalog(
  state: AgentSessionState | undefined,
  fallback: SessionMode[],
  catalogRuntimeId?: string,
  paneRuntimeId?: string,
): SessionMode[] {
  return sessionSnapshotModes(state, paneRuntimeId, catalogRuntimeId)
    ?? (paneRuntimeId === undefined || paneRuntimeId === catalogRuntimeId ? fallback : []);
}
