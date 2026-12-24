import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Project } from '../../state/chatTypes';
import type { FilesPaneItem } from '../../state/paneItems';

const H = vi.hoisted(() => {
  const ReactMod = require('react') as typeof import('react');
  return {
    browse: vi.fn(), read: vi.fn(), projects: [] as Project[],
    ChatNodeStoreContext: ReactMod.createContext({ getNode: () => undefined }), actions: {} as Record<string, unknown>,
  };
});
declare const require: (id: string) => unknown;
const { webcrypto } = require('node:crypto') as { webcrypto: Crypto };

vi.mock('../../services/api/backendConnections', () => ({ browseLocalFileDirectory: H.browse }));
vi.mock('../../config/backendConnections', async importOriginal => {
  const actual = await importOriginal<typeof import('../../config/backendConnections')>();
  return { ...actual, projectConnectionId: (project: Project) => project.backendConnectionId ?? actual.LOCAL_BACKEND_CONNECTION_ID };
});
vi.mock('../../services/api', () => ({ fetchArtifactContent: H.read }));
vi.mock('../../lib/electronBridge', () => ({ getElectron: () => null }));
vi.mock('../../hooks/usePaneShellStyle', () => ({ usePaneShellStyle: () => ({ style: {} }) }));
vi.mock('../MarkdownContent', () => ({ default: ({ text }: { text: string }) => <div>{text}</div> }));
vi.mock('../SelectionActions', () => ({ default: () => null }));
vi.mock('../../state/chatStore', () => ({
  ChatNodeStoreContext: H.ChatNodeStoreContext,
  useChatStore: () => ({ focusedNodeId: null }),
  useChatProjects: () => ({ projects: H.projects }),
  useChatActions: () => H.actions,
}));
vi.mock('../../state/prefs', () => ({ usePrefs: () => ({ prefs: { terminalPalette: 'dark' } }) }));

const noop = () => {};
H.actions = {
  focusPane: noop, activateTree: noop, updatePaneItem: noop, createChildChat: noop,
  createThread: noop, sendMessage: noop, addPendingComment: noop,
};

import FilesPane from './FilesPane';
import { PaneViewStateProvider } from './PaneViewState';

const fileBrowser = (id = 'p1'): FilesPaneItem => ({ id: `files:${id}`, kind: 'files', projectId: id, treeId: null, title: 'Files', createdAt: 1 });
const first = fileBrowser();
const second = fileBrowser('p2');
const area = (item: FilesPaneItem): FilesPaneItem => ({ ...item, id: `files-area:${item.projectId}`, createdAt: 0 });
function renderPage(item = first, visible = true, open = true) {
  // The pages area is not in the open pane list. Switching pages unmounts it
  // without replacing or closing either descriptor.
  return <PaneViewStateProvider items={open ? { [item.id]: item } : {}}>
    {visible && open && <FilesPane item={area(item)} standalone />}
  </PaneViewStateProvider>;
}
function renderEditor() {
  const rendered = render(renderPage()); // initial editor
  let current = rendered;
  return {
    show: (item = first, visible = true, open = true) => current.rerender(renderPage(item, visible, open)),
    remount: (item = first, visible = true, open = true) => {
      current.unmount(); current = render(renderPage(item, visible, open));
    },
  };
}
async function openFile() {
  await screen.findByRole('button', { name: 'repo' });
  expect(document.querySelector('pre')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'src' }));
    fireEvent.click(await screen.findByRole('button', { name: 'app.ts' }));
  await waitFor(() => expect(document.querySelector('pre')).not.toBeNull());
  return document.querySelector('[data-pane-kind="file"] .term-scrollbar') as HTMLDivElement;
}
async function restoredScroll() {
  await waitFor(() => expect(document.querySelector('pre')).not.toBeNull());
  return document.querySelector('[data-pane-kind="file"] .term-scrollbar') as HTMLDivElement;
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  H.projects = ['p1', 'p2'].map(id => ({ id, name: id, cwd: '/repo', folders: [{ id: 'root', path: '/repo', addedAt: 1 }], chatIds: [], edges: [], trees: [], activeTreeId: null, artifacts: [], createdAt: 1 }));
  H.browse.mockReset().mockImplementation(async (path: string) => ({ path, entries: path === '/repo'
    ? [{ name: 'src', path: '/repo/src', kind: 'directory' }]
    : [{ name: 'app.ts', path: '/repo/src/app.ts', kind: 'file' }] }));
  const content = Array.from({ length: 500 }, (_, index) => `const line${index} = ${index};`).join('\n');
  H.read.mockReset().mockResolvedValue({ content, size: content.length, modifiedAt: 42, extension: 'ts' });
  vi.spyOn(console, 'error');
});

describe('Files editor navigation state', () => {
  it('restores the open file, expanded tree and both reading axes after leaving the editor', async () => {
    const { show } = renderEditor();
    const scroll = await openFile();
    scroll.scrollTop = 640;
    scroll.scrollLeft = 80;
    fireEvent.scroll(scroll);
    fireEvent.change(screen.getByRole('textbox', { name: 'Filter files' }), { target: { value: 'app' } });
    show(first, false, true);
    show();
    const restored = await restoredScroll();
    expect(restored.scrollTop).toBe(640);
    expect(restored.scrollLeft).toBe(80);
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Filter files' }).value).toBe('app');
    expect(await screen.findByRole('button', { name: 'app.ts' })).toBeTruthy();
    expect(H.read).toHaveBeenCalledTimes(2);
  });

  it('keeps independent selections for workspaces that use the same directory', async () => {
    const { show } = renderEditor();
    (await openFile()).scrollTop = 510;
    fireEvent.scroll(document.querySelector('[data-pane-kind="file"] .term-scrollbar')!);
    show(second);
    await screen.findByText('Select a file from the workspace tree');
    expect(document.querySelector('pre')).toBeNull();
    show();
    expect((await restoredScroll()).scrollTop).toBe(510);
  });

  it('keeps the restored tree and selection while a page is shown again', async () => {
    const { show } = renderEditor();
    const scroll = await openFile();
    scroll.scrollTop = 315;
    fireEvent.scroll(scroll);
    show(first, true, true);
    expect((await restoredScroll()).scrollTop).toBe(315);
    expect(await screen.findByRole('button', { name: 'app.ts' })).toBeTruthy();
  });

  it('does not restore a file from another backend or a closed editor', async () => {
    const { show, remount } = renderEditor();
    await openFile();
    show(first, true, false);
    H.projects = H.projects.map(project => ({ ...project, backendConnectionId: 'another-backend' }));
    show();
    expect(await screen.findByText('Select a file from the workspace tree')).toBeTruthy();
    expect(H.read).toHaveBeenCalledTimes(1);
    H.projects = H.projects.map(project => ({ ...project, backendConnectionId: undefined }));
    show(first, true, false);
    // Restore the original page scope only by mounting a new provider.
    remount();
    expect(await screen.findByText('Select a file from the workspace tree')).toBeTruthy();
  });
});
