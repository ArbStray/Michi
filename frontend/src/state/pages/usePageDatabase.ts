import { useCallback, useEffect } from 'react';
import type { PageDatabase, PageDatabaseEditOp, PageWriteResult } from 'michi-shared';
import { editPageDatabase, fetchPageDatabase, pageEditFailure, type PageApiIdentity } from '../../services/api/pages';
import { notifyPageChanged, subscribePageChanges, type PageEventIdentity } from './pageEvents';
import {
  loadResource,
  pollResource,
  readResource,
  resourceKey,
  useResource,
  writeResource,
} from './resourceCache';

export interface UsePageDatabaseOptions extends PageApiIdentity {
  databaseId: string;
  enabled?: boolean;
}

export interface UsePageDatabaseResult {
  database: PageDatabase | null;
  status: 'loading' | 'ready' | 'error';
  error: string | null;
  stale: boolean;
  refresh: () => void;
  edit: (ops: PageDatabaseEditOp[]) => Promise<{ database: PageDatabase; changes: PageWriteResult }>;
}

const DATABASE_POLL_MS = 10_000;

export function pageDatabaseResourceKey(connectionId: string, workspaceId: string, databaseId: string): string {
  return resourceKey('page-database', connectionId, workspaceId, databaseId);
}

export function usePageDatabase({ backendConnectionId, workspaceId, databaseId, enabled = true }: UsePageDatabaseOptions): UsePageDatabaseResult {
  const key = pageDatabaseResourceKey(backendConnectionId, workspaceId, databaseId);
  const snapshot = useResource<PageDatabase>(key);

  const refresh = useCallback((changed?: PageEventIdentity, dedupe = false) => {
    if (!enabled || !workspaceId || !databaseId) return;
    const current = readResource<PageDatabase>(key).data;
    void loadResource(key, async (signal) => {
      const database = await fetchPageDatabase(databaseId, {
        backendConnectionId,
        workspaceId,
        signal,
        ...(current ? { since: current.revision } : {}),
      });
      if (database) return database;
      if (current) return current;
      throw new Error('Database returned unchanged before an initial snapshot');
    }, undefined, { dedupe: dedupe || !!changed, version: changed });
  }, [backendConnectionId, databaseId, enabled, key, workspaceId]);

  useEffect(() => { if (enabled) refresh(undefined, true); }, [enabled, refresh]);
  useEffect(() => {
    if (!enabled) return undefined;
    return subscribePageChanges({ backendConnectionId, workspaceId, databaseId }, refresh);
  }, [backendConnectionId, databaseId, enabled, refresh, workspaceId]);
  useEffect(() => (enabled ? pollResource(key, DATABASE_POLL_MS, refresh) : undefined), [enabled, key, refresh]);

  const edit = useCallback(async (ops: PageDatabaseEditOp[]) => {
    const current = readResource<PageDatabase>(key);
    if (!enabled || !databaseId || !current.data || current.stale || current.status !== 'ready') {
      throw new Error('Database is not ready for editing');
    }
    try {
      const answer = await editPageDatabase(databaseId, { revision: current.data.revision, ops }, { backendConnectionId, workspaceId });
      writeResource(key, answer.database);
      notifyPageChanged({ backendConnectionId, workspaceId, databaseId });
      return answer;
    } catch (error) {
      if (pageEditFailure(error) === 'stale') refresh();
      throw error;
    }
  }, [backendConnectionId, databaseId, enabled, key, refresh, workspaceId]);

  return {
    database: snapshot.data,
    status: snapshot.status,
    error: snapshot.error,
    stale: snapshot.stale,
    refresh,
    edit,
  };
}
