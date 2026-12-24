import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Project } from '../../state/chatTypes';
import type { FilePaneItem } from '../../state/paneItems';

const H = vi.hoisted(() => ({
  browse: vi.fn(),
  getElectron: vi.fn(),
  project: null as unknown as Project,
  preview: null as FilePaneItem | null,
}));

vi.mock('../../services/api/backendConnections', () => ({ browseLocalFileDirectory: H.browse }));
vi.mock('../../lib/electronBridge', () => ({ getElectron: H.getElectron }));
vi.mock('../../hooks/usePaneShellStyle', () => ({ usePaneShellStyle: () => ({ style: {}, recede: null }) }));
vi.mock('./FilePane', () => ({ default: ({ item }: { item: FilePaneItem }) => {
  H.preview = item;
  return <div>preview:{item.filePath}</div>;
} }));
vi.mock('../../state/chatStore', () => ({
  useChatProjects: () => ({ projects: [H.project] }),
  useChatActions: () => ({ focusPane: vi.fn() }),
}));

import FilesPane from './FilesPane';

function project(overrides: Partial<Project> = {}): Project {
  return {
    id: 'p1', name: 'Workspace', cwd: '/repo', folders: [{ id: 'root', path: '/repo', addedAt: 1 }],
    chatIds: [], edges: [], trees: [], activeTreeId: 'existing-tree', artifacts: [], createdAt: 1, ...overrides,
  };
}

function renderPane() {
  return render(<FilesPane standalone item={{ id: 'files', kind: 'files', projectId: 'p1', treeId: null, title: 'Files', createdAt: 1 }} />);
}

beforeEach(() => {
  H.project = project();
  H.preview = null;
  H.getElectron.mockReset().mockReturnValue(undefined);
  H.browse.mockReset().mockImplementation(async (path: string) => path === '/repo'
    ? { path, parent: '/', entries: [{ name: 'src', path: '/repo/src', kind: 'directory' }, { name: 'README.md', path: '/repo/README.md', kind: 'file' }] }
    : { path, parent: '/repo', entries: [{ name: 'app.ts', path: '/repo/src/app.ts', kind: 'file' }] });
});

describe('FilesPane editor tree', () => {
  it('uses the protected local backend browser outside Electron and opens a file in FilePane', async () => {
    renderPane();
    fireEvent.click(await screen.findByRole('button', { name: 'README.md' }));
    expect(await screen.findByText('preview:/repo/README.md')).toBeTruthy();
    expect(H.preview).toMatchObject({ projectId: 'p1', treeId: null, viewMode: 'rendered' });
    expect(H.browse).toHaveBeenCalledWith('/repo');
  });

  it('expands nested folders and lists every workspace root', async () => {
    H.project = project({ folders: [
      { id: 'one', path: '/repo', addedAt: 1 },
      { id: 'two', path: '/shared', addedAt: 2 },
    ] });
    H.browse.mockImplementation(async (path: string) => ({ path, parent: '/', entries: path === '/repo'
      ? [{ name: 'src', path: '/repo/src', kind: 'directory' }]
      : path === '/repo/src' ? [{ name: 'app.ts', path: '/repo/src/app.ts', kind: 'file' }]
        : [{ name: 'shared.md', path: '/shared/shared.md', kind: 'file' }] }));
    renderPane();
    await waitFor(() => expect(H.browse).toHaveBeenCalledWith('/shared'));
    fireEvent.click(await screen.findByRole('button', { name: 'src' }));
    fireEvent.click(await screen.findByRole('button', { name: 'app.ts' }));
    expect(await screen.findByText('preview:/repo/src/app.ts')).toBeTruthy();
  });

  it('keeps the native Electron directory listing when the bridge is available', async () => {
    const listDirectory = vi.fn().mockResolvedValue([{ name: 'native.ts', path: '/repo/native.ts', kind: 'file' }]);
    H.getElectron.mockReturnValue({ listDirectory });
    renderPane();
    expect(await screen.findByRole('button', { name: 'native.ts' })).toBeTruthy();
    expect(listDirectory).toHaveBeenCalledWith('/repo', ['/repo']);
    expect(H.browse).not.toHaveBeenCalled();
  });

  it('filters the visible file rows with the shared compact search field', async () => {
    renderPane();
    await screen.findByRole('button', { name: 'README.md' });
    const input = screen.getByRole('textbox', { name: 'Filter files' });
    expect(input.closest('label')?.className).toBe('ui-search ui-search--compact');
    fireEvent.change(input, { target: { value: 'readme' } });
    expect(screen.getByRole('button', { name: 'README.md' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'src' })).toBeNull();
  });
});
