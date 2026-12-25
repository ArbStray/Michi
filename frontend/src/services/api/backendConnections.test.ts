import { afterEach, expect, it, vi } from 'vitest';
import { browseLocalFileDirectory, connectRemoteDesktop, RemoteConnectionFailure } from './backendConnections';

afterEach(() => vi.unstubAllGlobals());

it('reads cross-machine approval and saves it with the app UI token', async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ requireApproval: false })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ requireApproval: true })));
  vi.stubGlobal('fetch', fetcher);
  vi.stubGlobal('electron', { uiToken: async () => 'app-test-token' });
  expect(await getCrossMachineSettings()).toEqual({ requireApproval: false });
  expect(await updateCrossMachineSettings({ requireApproval: true })).toEqual({ requireApproval: true });
  const [url, request] = fetcher.mock.calls[1];
  expect(url).toContain('/cross-machine-settings');
  expect(request.method).toBe('PATCH');
  expect(new Headers(request.headers).get('x-michi-ui-token')).toBe('app-test-token');
  expect(JSON.parse(request.body)).toEqual({ requireApproval: true });
});

function stream(parts: string[]) {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({ start(controller) {
    for (const part of parts) controller.enqueue(encoder.encode(part));
    controller.close();
  } }), { headers: { 'Content-Type': 'application/x-ndjson' } });
}

it('consumes progress and setup results split across network chunks', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => stream([
    '{"type":"pro', 'gress","message":"Building…"}\n{"type":"result","res',
    'ult":{"kind":"install_required","host":"build+"}}',
  ])));
  const progress = vi.fn();
  expect(await connectRemoteDesktop('build+', false, progress)).toEqual({ kind: 'install_required', host: 'build+' });
  expect(progress).toHaveBeenCalledWith('Building…');
});

it('surfaces setup errors and rejects streams that end without a result', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => stream(['{"type":"error","message":"Sign in with ssh build+"}\n'])));
  await expect(connectRemoteDesktop('build+', false, () => {})).rejects.toThrow('Sign in with ssh build+');
  vi.stubGlobal('fetch', vi.fn(async () => stream(['{"type":"progress","message":"Connecting"}\n'])));
  await expect(connectRemoteDesktop('build+', false, () => {})).rejects.toThrow('before it completed');
});

it('retrieves persisted diagnostics after a stream ends without a result', async () => {
  const diagnostic = { id: 'attempt-1', host: 'build+', stage: 'source', startedAt: 'now', log: 'repository access denied', truncated: false };
  const fetcher = vi.fn().mockResolvedValueOnce(stream([
    '{"type":"attempt","id":"attempt-1"}\n{"type":"progress","stage":"source","message":"Fetching source"}\n',
  ])).mockResolvedValueOnce(new Response(JSON.stringify(diagnostic)));
  vi.stubGlobal('fetch', fetcher);
  try { await connectRemoteDesktop('build+', false, () => {}); throw new Error('expected rejection'); }
  catch (error) { expect((error as RemoteConnectionFailure).diagnostic.log).toContain('repository access denied'); }
  expect(fetcher.mock.calls[1][0]).toContain('/diagnostics/attempt-1');
});

it('retains the received timeline when both streaming and log retrieval fail', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(stream([
    '{"type":"attempt","id":"attempt-1"}\n{"type":"progress","stage":"build","message":"Building remotely"}\n',
  ])).mockRejectedValueOnce(new TypeError('gateway offline')));
  try { await connectRemoteDesktop('build+', false, () => {}); throw new Error('expected rejection'); }
  catch (error) { const report = (error as RemoteConnectionFailure).diagnostic; expect(report.stage).toBe('build'); expect(report.log).toContain('Building remotely'); expect(report.log).toContain('gateway offline'); }
});

it('asks the protected local directory route to include files', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({
    path: '/repo', parent: '/', entries: [{ name: 'a.ts', path: '/repo/a.ts', kind: 'file' }],
  })));
  vi.stubGlobal('fetch', fetcher);
  expect(await browseLocalFileDirectory('/repo')).toMatchObject({ entries: [{ kind: 'file' }] });
  expect(fetcher.mock.calls[0][0]).toContain('/backend-connections/local/directories?path=%2Frepo&files=1');
});
