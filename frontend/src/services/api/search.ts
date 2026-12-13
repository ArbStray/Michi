import type { NodeGroupedSearchResponse } from 'michi-shared';
import { backendFetch } from './backendRequest';
import { activeBackendApiBase, backendApiBase, workspaceBackendApiBase } from '../../config/backendConnections';

export type { NodeGroupedResult, NodeGroupedSnippet } from 'michi-shared';

export async function searchNodesGrouped(
  query: string,
  workspaceId?: string,
  limit = 30,
  options?: { connectionId?: string; signal?: AbortSignal },
): Promise<NodeGroupedSearchResponse> {
  const params = new URLSearchParams({ q: query, mode: 'grouped', limit: String(limit) });
  if (workspaceId) params.set('workspaceId', workspaceId);
  const base = options?.connectionId !== undefined ? backendApiBase(options.connectionId)
    : workspaceId ? workspaceBackendApiBase(workspaceId) : activeBackendApiBase();
  const res = await backendFetch(`${base}/search?${params}`, { signal: options?.signal });
  if (!res.ok) throw new Error(`searchNodesGrouped failed: ${res.status}`);
  return res.json();
}
