import { describe, expect, it } from 'vitest';
import { backendEntityId } from '../../config/backendIdentity';
import type { PaneItem } from '../paneItems';
import { mockName, timeItemOf } from './timeItem';

const base = { id: 'pane-1', projectId: 'ws', treeId: 't', title: 'Title', createdAt: 1 };

describe('timeItemOf', () => {
  it('counts a chat pane as its thread, under the backend’s own ids', () => {
    const remoteWs = backendEntityId('devbox', 'ws-r');
    expect(timeItemOf({ kind: 'thread', projectId: remoteWs, rootNodeId: backendEntityId('devbox', 'root-1'), title: ' Plan ' })).toEqual({
      connectionId: 'devbox',
      item: { key: 'thread:root-1', kind: 'thread', title: 'Plan', workspaceId: 'ws-r' },
    });
  });

  it('counts a mock once, from its file under mocks/', () => {
    const file = { ...base, kind: 'file', filePath: '/home/me/Michi/mocks/today-refresh/site/index.html', viewMode: 'rendered' } as PaneItem;
    expect(timeItemOf({ kind: 'pane', pane: file })?.item).toEqual({ key: 'mock:today-refresh', kind: 'mock', title: 'today-refresh', workspaceId: 'ws' });
    expect(mockName({ url: 'https://example.com/mocks/x/' })).toBeNull();
  });

  it('names other panes by what they show, and leaves the launcher out', () => {
    const page = { ...base, kind: 'page', backendConnectionId: 'local', workspaceId: 'ws', pageId: 'pg-1' } as PaneItem;
    const web = { ...base, kind: 'browser', surfaceId: 's', url: 'https://code.example.com/reviews/1' } as PaneItem;
    const file = { ...base, kind: 'file', filePath: '/repo/src/app.ts', viewMode: 'source' } as PaneItem;
    const launcher = { ...base, kind: 'launcher' } as PaneItem;
    expect(timeItemOf({ kind: 'pane', pane: page })?.item).toMatchObject({ key: 'page:pg-1', kind: 'page', title: 'Title' });
    expect(timeItemOf({ kind: 'pane', pane: web })?.item).toMatchObject({ key: 'web:code.example.com', kind: 'web', title: 'code.example.com' });
    expect(timeItemOf({ kind: 'pane', pane: file })?.item).toMatchObject({ key: 'file:/repo/src/app.ts', title: 'app.ts' });
    expect(timeItemOf({ kind: 'pane', pane: launcher })).toBeNull();
    expect(timeItemOf(null)).toBeNull();
  });
});
