import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import TerminalShell from './TerminalShell';
import { PrefsProvider } from '../../state/prefs';
import type { Project } from '../../state/chatTypes';

const H = vi.hoisted(() => ({ selectProject: vi.fn() }));
const workspace: Project = {
  id: 'p1', name: 'Michi', cwd: '/repo', folders: [{ id: 'root', path: '/repo', addedAt: 1 }],
  chatIds: [], edges: [], trees: [], activeTreeId: null, artifacts: [], createdAt: 1,
};

vi.mock('./pages/Home', () => ({ default: () => <div>Conversation home</div> }));
vi.mock('./pages/Dashboard', () => ({ default: () => <div>Conversation dashboard</div> }));
vi.mock('./FilesPane', () => ({ default: ({ item, standalone }: { item: { projectId: string }; standalone?: boolean }) => (
  <div>Files editor {item.projectId} {standalone ? 'standalone' : ''}</div>
) }));
vi.mock('../NewWorkspaceDialog', () => ({ default: () => null }));
vi.mock('./scheduled/useScheduledJobs', () => {
  const snapshot = () => ({ jobs: [], loading: false, unavailable: false });
  return { useScheduledJobs: snapshot, useScheduledJobsSnapshot: snapshot };
});
vi.mock('../../state/pages/useSpaces', () => ({ useSpaces: () => ({ spaces: [], status: 'ready', error: null, refresh: vi.fn() }) }));
vi.mock('../../state/chatStore', async () => {
  const actual = await vi.importActual<any>('../../state/chatStore');
  return {
    ...actual,
    useChatProjects: () => ({
      activeProject: workspace, activeProjectId: workspace.id, projects: [workspace], order: [workspace.id], edges: [], theme: 'light', availableModes: [],
      agentStatus: null, warmFailedError: null, focusedNodeId: null, selection: new Set<string>(), hydrated: true, treeSelection: new Set<string>(),
    }),
    useChatPanes: () => ({ openPanes: [], focusedPane: null, focusNonce: 0, paneItems: {}, viewMode: 'single' as const }),
    useChatActions: () => ({
      createProject: vi.fn(), enterChatsWorkspace: () => Promise.resolve('p1'), focusPane: vi.fn(), closePane: vi.fn(), openPane: vi.fn(),
      createBlankChild: vi.fn(), restoreLastDeletion: vi.fn(), clearSelection: vi.fn(), clearTreeSelection: vi.fn(), selectAllTrees: vi.fn(),
      selectProject: H.selectProject,
    }),
    useStructuralSelector: (selector: (nodes: Record<string, unknown>) => unknown) => selector({}),
    useChatNodesSnapshot: () => ({}),
    useNodesSelector: (selector: (nodes: Record<string, unknown>) => unknown) => selector({}),
    useChatNodeReader: () => () => undefined,
    useChatNode: () => null,
    chatLabel: () => '',
  };
});

describe('TerminalShell Files area', () => {
  beforeEach(() => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false, reduceMotion: true }));
    H.selectProject.mockReset();
  });

  it('replaces the Pages and Scheduled rail entries with the read-only Files editor', async () => {
    render(<PrefsProvider><TerminalShell /></PrefsProvider>);
    const areas = screen.getByRole('navigation', { name: 'Areas' });
    expect(within(areas).queryByRole('button', { name: 'Pages' })).toBeNull();
    expect(within(areas).queryByRole('button', { name: 'Scheduled' })).toBeNull();
    fireEvent.click(within(areas).getByRole('button', { name: 'Files' }));
    expect(await screen.findByText('Files editor p1 standalone')).toBeTruthy();
    expect(within(screen.getByLabelText('File workspaces')).getByRole('button', { name: 'Michi' }).getAttribute('aria-current')).toBe('true');
    expect(document.querySelector('.terminal-topbar-breadcrumb')?.textContent).toContain('FILES');
  });
});
