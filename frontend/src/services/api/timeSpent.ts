import type { TimeBeatInput, TimeSpentSnapshot } from 'michi-shared';
import { backendApiBase } from '../../config/backendConnections';
import { backendEntityId } from '../../config/backendIdentity';
import { backendFetch } from './backendRequest';

/** The backend answered 404: it has no time routes (an older backend). */
export class TimeRoutesMissing extends Error {}

/** POST /profile/time/beat on the backend that holds the item. Ids are the backend's own. */
export async function postTimeBeat(connectionId: string, input: TimeBeatInput): Promise<void> {
  const res = await backendFetch(`${backendApiBase(connectionId)}/profile/time/beat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  }, { mapPayload: false });
  if (res.status === 404) throw new TimeRoutesMissing();
  if (!res.ok) throw new Error(`postTimeBeat failed: ${res.status}`);
}

/** GET /profile/time: workspace ids come back as this window names them. */
export async function fetchTimeSpent(connectionId: string, from: number, to: number, signal?: AbortSignal): Promise<TimeSpentSnapshot> {
  const query = new URLSearchParams({ from: String(from), to: String(to) });
  const res = await backendFetch(`${backendApiBase(connectionId)}/profile/time?${query}`, { signal }, { mapPayload: false });
  if (res.status === 404) throw new TimeRoutesMissing();
  if (!res.ok) throw new Error(`fetchTimeSpent failed: ${res.status}`);
  const body = await res.json() as TimeSpentSnapshot;
  if (!body || !Array.isArray(body.items) || !Array.isArray(body.spans) || typeof body.totalMs !== 'number') {
    throw new Error('fetchTimeSpent returned a malformed snapshot');
  }
  return {
    ...body,
    items: body.items.map((item) => ({ ...item, workspaceId: item.workspaceId ? backendEntityId(connectionId, item.workspaceId) : null })),
  };
}
