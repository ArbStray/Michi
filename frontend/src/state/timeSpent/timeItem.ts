import type { TimeItem } from 'michi-shared';
import { backendConnectionIdForWorkspace } from '../../config/backendConnections';
import { LOCAL_BACKEND_CONNECTION_ID, remoteEntityIdentity } from '../../config/backendIdentity';
import type { PaneItem } from '../paneItems';

/** An item and the backend that holds it, where its beats go. */
export interface TrackedItem {
  connectionId: string;
  item: TimeItem;
}

/** What the shell has in front of the user, as the tracker needs it. */
export type TimeView =
  /** A chat pane: its thread counts. */
  | { kind: 'thread'; projectId: string; rootNodeId: string; title: string }
  /** Any other pane. */
  | { kind: 'pane'; pane: PaneItem }
  /** A Page open on its own route. */
  | { kind: 'page'; backendConnectionId: string; workspaceId: string; pageId: string; title: string };

const TITLE_MAX = 200;
const MOCK_PATH = /(?:^|\/)mocks\/([^/]+)\//;

/** An id as its own backend names it. */
const raw = (id: string) => remoteEntityIdentity(id)?.id ?? id;
const lastSegment = (path: string) => path.replace(/\/+$/, '').split('/').pop() || path;

function tracked(workspaceId: string, item: Omit<TimeItem, 'workspaceId'>): TrackedItem {
  return {
    connectionId: backendConnectionIdForWorkspace(workspaceId),
    item: { ...item, title: item.title.trim().slice(0, TITLE_MAX) || item.key, workspaceId: raw(workspaceId) },
  };
}

/** A mock's name, from its file under mocks/<name>/. */
export function mockName(location: { filePath?: string; url?: string }): string | null {
  if (location.filePath) return MOCK_PATH.exec(location.filePath)?.[1] ?? null;
  return null;
}

function paneItem(pane: PaneItem): TrackedItem | null {
  switch (pane.kind) {
    case 'page':
      return tracked(pane.workspaceId, { key: `page:${raw(pane.pageId)}`, kind: 'page', title: pane.title });
    case 'file':
    case 'diff': {
      const mock = mockName({ filePath: pane.filePath });
      return mock
        ? tracked(pane.projectId, { key: `mock:${mock}`, kind: 'mock', title: mock })
        : tracked(pane.projectId, { key: `file:${pane.filePath}`, kind: 'file', title: lastSegment(pane.filePath) });
    }
    case 'browser': {
      const mock = mockName({ url: pane.url });
      if (mock) return tracked(pane.projectId, { key: `mock:${mock}`, kind: 'mock', title: mock });
      let host = '';
      try { host = new URL(pane.url).host; } catch { return null; }
      return host ? tracked(pane.projectId, { key: `web:${host}`, kind: 'web', title: host }) : null;
    }
    case 'review':
      return tracked(pane.projectId, { key: `review:${pane.boundNodeId ? raw(pane.boundNodeId) : pane.id}`, kind: 'review', title: pane.title });
    case 'terminal':
      return tracked(pane.projectId, { key: `terminal:${pane.cwd}`, kind: 'terminal', title: lastSegment(pane.cwd) });
    case 'workflow-run':
      return tracked(pane.projectId, { key: `workflow:${pane.runId}`, kind: 'workflow', title: pane.title });
    default:
      // A launcher or the file list is a way to something else.
      return null;
  }
}

/** The item the user has in front of them, or null when nothing counts. */
export function timeItemOf(view: TimeView | null): TrackedItem | null {
  if (!view) return null;
  if (view.kind === 'thread') {
    return tracked(view.projectId, { key: `thread:${raw(view.rootNodeId)}`, kind: 'thread', title: view.title });
  }
  if (view.kind === 'page') {
    return {
      connectionId: view.backendConnectionId,
      item: { key: `page:${raw(view.pageId)}`, kind: 'page', title: view.title.trim().slice(0, TITLE_MAX) || 'Page', workspaceId: raw(view.workspaceId) },
    };
  }
  return paneItem(view.pane);
}

/** Today in the Companion panel: Michi's own, on this window's backend. */
export const TODAY_ITEM: TrackedItem = {
  connectionId: LOCAL_BACKEND_CONNECTION_ID,
  item: { key: 'today', kind: 'today', title: 'Today', workspaceId: null },
};

export function sameTrackedItem(a: TrackedItem | null, b: TrackedItem | null): boolean {
  return !!a && !!b && a.connectionId === b.connectionId && a.item.key === b.item.key;
}
