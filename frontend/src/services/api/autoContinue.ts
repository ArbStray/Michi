import { parseAutoContinuePlan, type AutoContinuePlan } from 'michi-shared';
import { nodeBackendApiBase } from '../../config/backendConnections';
import { backendFetch } from './backendRequest';

/**
 * The continuation the node's backend waits to start for its failed turn
 * (GET /nodes/:nodeId/auto-continue, backend routes/autoContinue.ts): the
 * turn it continues and its plan, or null when none waits.
 */
export async function fetchAutoContinuePlan(nodeId: string, signal?: AbortSignal): Promise<{ turnId: string; plan: AutoContinuePlan } | null> {
  const res = await backendFetch(`${nodeBackendApiBase(nodeId)}/nodes/${encodeURIComponent(nodeId)}/auto-continue`, signal ? { signal } : {});
  if (!res.ok) throw new Error(`Continuation: HTTP ${res.status}`);
  const body = await res.json() as { turnId?: unknown; plan?: unknown } | null;
  const plan = parseAutoContinuePlan(body?.plan);
  return plan && typeof body?.turnId === 'string' && body.turnId ? { turnId: body.turnId, plan } : null;
}

/** Don't resume: the backend withdraws the continuation waiting for `turnId` (turn ids are not scoped). */
export async function declineAutoContinue(nodeId: string, turnId: string): Promise<void> {
  const res = await backendFetch(`${nodeBackendApiBase(nodeId)}/nodes/${encodeURIComponent(nodeId)}/auto-continue/decline`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ turnId }),
  });
  if (!res.ok) throw new Error(`Don’t resume: HTTP ${res.status}`);
}
