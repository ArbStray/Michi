import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendEntityId } from '../../config/backendIdentity';

const row = { workspace: { id: 'ws', name: 'From backend' }, nodes: [], trees: [] };
const cursor = { epoch: 'boot', seq: 42 };
const snapshot = () => Response.json({ workspaces: [row], structureCursor: cursor });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetModules();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

async function boot(requireAuth = false, meta = vi.fn(async () => snapshot())) {
  const auth = deferred<Response>();
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => (
    String(input).endsWith('/auth-config') ? auth.promise : meta()
  ));
  await import('../../state/bootReads');
  // Both requests start while auth is still pending, before any app caller.
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(meta).toHaveBeenCalledTimes(1);
  auth.resolve(Response.json({ requireAuth }));
  const api = await import('./persistence');
  const authApi = await import('../auth');
  return { api, authApi, fetch, meta };
}

const firstScreen = (nodeIds: string[] = []) => ({ firstScreen: { nodeIds } });

describe('entry boot reads', () => {
  it('consumes the auth probe and identical meta response once, applying the cursor only on consumption', async () => {
    const { api, authApi, fetch, meta } = await boot();
    expect(api.takeHydrationStructureCursor('local')).toBeUndefined();
    expect(await authApi.fetchAuthConfig()).toEqual({ requireAuth: false });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await api.fetchAllWorkspacesMeta('local', undefined, firstScreen())).toEqual([row]);
    expect(meta).toHaveBeenCalledTimes(1);
    expect(api.takeHydrationStructureCursor('local')).toEqual(cursor);
    expect(api.takeHydrationStructureCursor('local')).toBeUndefined();
    await authApi.fetchAuthConfig();
    await api.fetchAllWorkspacesMeta('local', undefined, firstScreen());
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(meta).toHaveBeenCalledTimes(2);
  });

  it('leaves a mismatched query unconsumed and shares hydration’s filtered pane ids', async () => {
    sessionStorage.setItem('michi:panes:open', JSON.stringify({
      'ws::tree': ['local/a', backendEntityId('remote', 'node'), 'bad,id', 'x'.repeat(257), 'pane:review:chat:n'],
    }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'ws::tree': 'focused' }));
    const { api, meta, fetch } = await boot();
    const earlyUrl = String(fetch.mock.calls[1][0]);
    expect(new URL(earlyUrl, window.location.href).searchParams.get('nodes')).toBe('focused,local/a');
    await api.fetchAllWorkspacesMeta('local', undefined, firstScreen(['different']));
    expect(meta).toHaveBeenCalledTimes(2);
    await api.fetchAllWorkspacesMeta('local', undefined, firstScreen(['focused', 'local/a']));
    expect(meta).toHaveBeenCalledTimes(2);
  });

  it('does not reuse the local snapshot for a remote connection or full read', async () => {
    const { api, meta } = await boot();
    await api.fetchAllWorkspacesMeta('remote', undefined, firstScreen());
    await api.fetchAllWorkspacesMeta('local');
    expect(meta).toHaveBeenCalledTimes(3);
    await api.fetchAllWorkspacesMeta('local', undefined, firstScreen());
    expect(meta).toHaveBeenCalledTimes(3);
  });

  it('falls through a rejected early read to a fresh failure, then lets the retry succeed', async () => {
    const meta = vi.fn()
      .mockRejectedValueOnce(new Error('early connection refused'))
      .mockRejectedValueOnce(new Error('fresh connection refused'))
      .mockImplementation(async () => snapshot());
    const { api } = await boot(false, meta);
    await expect(api.fetchAllWorkspacesMeta('local', undefined, firstScreen())).rejects.toThrow('fresh connection refused');
    expect(meta).toHaveBeenCalledTimes(2);
    expect(await api.fetchAllWorkspacesMeta('local', undefined, firstScreen())).toEqual([row]);
    expect(meta).toHaveBeenCalledTimes(3);
  });

  it('discards an early response when auth is required, even if the consumer is already waiting', async () => {
    const auth = deferred<Response>();
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockImplementationOnce(() => auth.promise)
      .mockResolvedValueOnce(snapshot())
      .mockResolvedValueOnce(Response.json({ workspaces: [{ ...row, workspace: { id: 'signed-in' } }] }));
    await import('../../state/bootReads');
    expect(fetch).toHaveBeenCalledTimes(2);
    const api = await import('./persistence');
    const read = api.fetchAllWorkspacesMeta('local', undefined, firstScreen());
    expect(api.takeHydrationStructureCursor('local')).toBeUndefined();
    auth.resolve(Response.json({ requireAuth: true }));
    expect(await read).toEqual([{ ...row, workspace: { id: 'signed-in' } }]);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(api.takeHydrationStructureCursor('local')).toBeUndefined();
  });

  it('expires both early reads after five seconds', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const { api, authApi, fetch } = await boot();
    now.mockReturnValue(6000);
    await authApi.fetchAuthConfig();
    await api.fetchAllWorkspacesMeta('local', undefined, firstScreen());
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('preserves cancellation by leaving a signalled request on the normal fetch path', async () => {
    const { api, meta } = await boot();
    await api.fetchAllWorkspacesMeta('local', new AbortController().signal, firstScreen());
    expect(meta).toHaveBeenCalledTimes(2);
    await api.fetchAllWorkspacesMeta('local', undefined, firstScreen());
    expect(meta).toHaveBeenCalledTimes(2);
  });

  it.each(['?pagePreview=page&workspace=ws', '?specimen=native-blocks'])(
    'does not start app reads for standalone route %s', async (search) => {
      window.history.replaceState(null, '', `/${search}`);
      const fetch = vi.spyOn(globalThis, 'fetch');
      await import('../../state/bootReads');
      expect(fetch).not.toHaveBeenCalled();
    },
  );
});
