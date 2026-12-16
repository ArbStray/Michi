import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePageDatabase } from './usePageDatabase';

const api = vi.hoisted(() => ({ editPageDatabase: vi.fn(), fetchPageDatabase: vi.fn() }));

vi.mock('../../services/api/pages', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../services/api/pages')>(),
  ...api,
}));

afterEach(() => vi.clearAllMocks());

describe('usePageDatabase refresh state', () => {
  it('shares mount reads and starts a fresh read after an edit supersedes a pending refresh', async () => {
    const database = {
      id: 'database-shared-edit', workspaceId: 'workspace-shared-edit', title: 'Plan',
      columns: [], rows: [], views: [], revision: 1, updatedAt: 1,
    };
    const updated = { ...database, revision: 2 };
    let finishOld!: (value: typeof database) => void;
    api.fetchPageDatabase.mockReset()
      .mockResolvedValueOnce(database)
      .mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; }))
      .mockResolvedValue(updated);
    api.editPageDatabase.mockResolvedValue({
      database: updated,
      changes: { resource: { kind: 'database', id: database.id }, revision: 2, applied: [], proposed: [], rejected: [] },
    });
    const options = { backendConnectionId: 'local', workspaceId: database.workspaceId, databaseId: database.id };
    const first = renderHook(() => usePageDatabase(options));
    const second = renderHook(() => usePageDatabase(options));
    await waitFor(() => expect(second.result.current.database?.revision).toBe(1));
    expect(api.fetchPageDatabase).toHaveBeenCalledTimes(1);
    act(() => first.result.current.refresh());
    const oldSignal = api.fetchPageDatabase.mock.calls[1][1].signal as AbortSignal;
    await act(async () => { await first.result.current.edit([]); });
    expect(oldSignal.aborted).toBe(true);
    expect(api.fetchPageDatabase).toHaveBeenCalledTimes(3);
    await act(async () => { finishOld(database); });
    expect(first.result.current.database?.revision).toBe(2);
    expect(second.result.current.database?.revision).toBe(2);
  });

  it('keeps a confirmed database editable during refresh and marks it stale when refresh fails', async () => {
    const database = {
      id: 'database-cache-state', workspaceId: 'workspace-cache-state', title: 'Confirmed',
      columns: [], rows: [], views: [], revision: 1, updatedAt: 1,
    };
    let resolveRefresh!: (value: typeof database) => void;
    api.fetchPageDatabase
      .mockResolvedValueOnce(database)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveRefresh = resolve; }))
      .mockResolvedValueOnce(database)
      .mockRejectedValueOnce(new Error('offline'));
    api.editPageDatabase.mockResolvedValue({
      database: { ...database, revision: 2 },
      changes: { resource: { kind: 'database', id: database.id }, revision: 2, applied: [], proposed: [], rejected: [] },
    });

    const { result } = renderHook(() => usePageDatabase({
      backendConnectionId: 'local', workspaceId: database.workspaceId, databaseId: database.id,
    }));
    await waitFor(() => expect(result.current.database?.revision).toBe(1));

    act(() => result.current.refresh());
    expect(result.current.stale).toBe(false);
    await act(async () => { await result.current.edit([]); });
    expect(api.editPageDatabase).toHaveBeenCalledTimes(1);

    resolveRefresh(database);
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.stale).toBe(true));
    await expect(result.current.edit([])).rejects.toThrow('Database is not ready for editing');
  });

  it('reads the database again once when a write meets a newer revision, and still rejects', async () => {
    const database = {
      id: 'database-conflict', workspaceId: 'workspace-conflict', title: 'Plan',
      columns: [], rows: [], views: [], revision: 1, updatedAt: 1,
    };
    api.fetchPageDatabase.mockResolvedValue(database);
    const { result } = renderHook(() => usePageDatabase({
      backendConnectionId: 'local', workspaceId: database.workspaceId, databaseId: database.id,
    }));
    await waitFor(() => expect(result.current.database?.revision).toBe(1));
    api.fetchPageDatabase.mockClear();
    api.editPageDatabase.mockRejectedValue(Object.assign(new Error('Database revision changed'), { status: 409 }));
    await act(async () => { await expect(result.current.edit([])).rejects.toThrow('Database revision changed'); });
    expect(api.fetchPageDatabase).toHaveBeenCalledTimes(1);
  });
});
