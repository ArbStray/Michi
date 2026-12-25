import { afterEach, expect, it, vi } from 'vitest';
import { fetchTreeMessagePage, fetchWorkspaceStructure } from './persistence';
import { backendEntityId } from '../../config/backendIdentity';

afterEach(() => vi.unstubAllGlobals());

it('asks for every node\'s latest messages of a tree with a limit and no node', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ messages: [], pages: [] })));
  vi.stubGlobal('fetch', fetch);
  await fetchTreeMessagePage(backendEntityId('r', 'ws'), backendEntityId('r', 'tree'), 'r', undefined, { limit: 15 });
  const url = new URL(fetch.mock.calls[0][0], 'http://localhost');
  expect(url.pathname).toMatch(/\/backend-connections\/r\/proxy\/workspaces\/ws\/trees\/tree\/messages$/);
  expect(url.searchParams.get('limit')).toBe('15');
  expect(url.searchParams.has('nodeId')).toBe(false);
  expect(url.searchParams.has('beforeSeq')).toBe(false);
});

it('asks for turn pages within a byte budget when given one', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ messages: [], pages: [] })));
  vi.stubGlobal('fetch', fetch);
  await fetchTreeMessagePage(backendEntityId('r', 'ws'), backendEntityId('r', 'tree'), 'r', undefined,
    { nodeId: backendEntityId('r', 'n'), before: { seq: 4, id: 'm4' }, maxBytes: 4096 });
  const url = new URL(fetch.mock.calls[0][0], 'http://localhost');
  expect(Object.fromEntries(url.searchParams)).toEqual({ limit: '50', maxBytes: '4096', nodeId: 'n', beforeSeq: '4', beforeId: 'm4' });
});

it('asks for a workspace\'s structure whole, or as outlines around the threads named, with their server ids', async () => {
  const fetch = vi.fn().mockImplementation(async () => new Response('{}'));
  vi.stubGlobal('fetch', fetch);
  const ws = backendEntityId('r', 'ws');
  await fetchWorkspaceStructure(ws);
  await fetchWorkspaceStructure(ws, undefined, [backendEntityId('r', 'n1'), backendEntityId('r', 'n/2')]);
  await fetchWorkspaceStructure(ws, undefined, []);
  const urls = fetch.mock.calls.map(([url]) => new URL(url, 'http://localhost'));
  for (const url of urls) expect(url.pathname).toMatch(/\/backend-connections\/r\/proxy\/workspaces\/ws$/);
  expect(urls.map((url) => Object.fromEntries(url.searchParams))).toEqual([
    { meta: '1' }, { meta: '1', outline: '1', nodes: 'n1,n/2' }, { meta: '1', outline: '1' },
  ]);
});
