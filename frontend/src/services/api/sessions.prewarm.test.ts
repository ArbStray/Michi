import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { indexBackendProjects } from '../../config/backendConnections';
import { backendEntityId } from '../../config/backendIdentity';
import { prewarmSession } from './sessions';

const workspaceId = backendEntityId('remote-a', 'ws');
const nodeId = backendEntityId('remote-a', 'node:remote');

beforeEach(() => {
  indexBackendProjects([{ id: workspaceId, backendConnectionId: 'remote-a', chatIds: [nodeId] }]);
});
afterEach(() => { vi.restoreAllMocks(); });

it('routes a prewarm to the workspace backend using the server node id, with no settings body', async () => {
  const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
  await prewarmSession(nodeId, workspaceId);
  expect(String(request.mock.calls[0][0])).toContain('/backend-connections/remote-a/proxy/nodes/node%3Aremote/prewarm-session');
  expect(request.mock.calls[0][1]).toMatchObject({ method: 'POST' });
  expect(request.mock.calls[0][1]?.body).toBeUndefined();
});

it('falls back to the node backend when no workspace is supplied', async () => {
  const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
  await prewarmSession(nodeId);
  expect(String(request.mock.calls[0][0])).toContain('/backend-connections/remote-a/proxy/nodes/node%3Aremote/prewarm-session');
});
