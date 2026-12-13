import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({ bridge: null as object | null }));
const statuses = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../../lib/electronBridge', () => ({ getElectron: () => electron.bridge }));
vi.mock('../../config/backendConnections', () => ({ backendApiBase: () => '/api' }));
vi.mock('./backendRequest', () => ({
  backendFetch: vi.fn(async (url: string) => new Response(JSON.stringify(statuses.get(url.replace(/\/dictation\/status$/, ''))))),
}));
import { backendFetch } from './backendRequest';
import { dictationRelay, forgetDictationStatus } from './dictation';

const REMOTE = '/api/backend-connections/cdd/proxy';
beforeEach(() => { statuses.set('/api', { available: true }); statuses.set(REMOTE, { available: true }); });
afterEach(() => { electron.bridge = null; forgetDictationStatus('/api'); forgetDictationStatus(REMOTE); vi.clearAllMocks(); });

it('a browser or phone dictates through the workspace\'s backend', async () => {
  expect(await dictationRelay(REMOTE)).toEqual({ base: REMOTE, status: { available: true } });
  expect(backendFetch).toHaveBeenCalledTimes(1);
});

it('the desktop app dictates through its own backend for a remote workspace', async () => {
  electron.bridge = {};
  expect(await dictationRelay(REMOTE)).toEqual({ base: '/api', status: { available: true } });
  expect(vi.mocked(backendFetch).mock.calls.map(([url]) => url)).toEqual(['/api/dictation/status']);
});

it('without a usable sign-in on this machine the desktop app falls back to the workspace\'s backend', async () => {
  electron.bridge = {};
  statuses.set('/api', { available: false, code: 'sign_in' });
  expect(await dictationRelay(REMOTE)).toEqual({ base: REMOTE, status: { available: true } });
});

it('an account without voice is reported from this machine, not retried remotely', async () => {
  electron.bridge = {};
  statuses.set('/api', { available: false, code: 'not_enabled' });
  expect(await dictationRelay(REMOTE)).toEqual({ base: '/api', status: { available: false, code: 'not_enabled' } });
  expect(backendFetch).toHaveBeenCalledTimes(1);
});
