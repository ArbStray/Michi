import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TerminalShell from './TerminalShell';

const state = vi.hoisted(() => ({ sidebarCollapsed: false }));
vi.mock('../../state/chatStore', async () => {
  const actual = await vi.importActual<typeof import('../../state/chatStore')>('../../state/chatStore');
  const project = () => ({ id: 'local-ws', name: 'local-ws', artifacts: [], trees: [], chatIds: [], edges: [], activeTreeId: null, createdAt: 0 });
  return { ...actual, useChatProjects: () => ({ activeProject: project(), activeProjectId: 'local-ws', projects: [project()], order: [], edges: [], theme: 'light', availableModes: [], agentStatus: { customAgentsEnabled: true }, warmFailedError: null, focusedNodeId: null, selection: new Set(), hydrated: true, treeSelection: new Set() }), useChatPanes: () => ({ openPanes: [], focusedPane: null, focusNonce: 0, paneItems: {}, viewMode: 'single' as const }), useChatActions: () => ({ createProject: async () => 'p', enterChatsWorkspace: async () => 'p', focusPane: () => {}, closePane: () => {}, openPane: () => {}, createBlankChild: async () => {}, restoreLastDeletion: () => null, clearSelection: () => {}, clearTreeSelection: () => {}, selectAllTrees: () => {} }), useStructuralSelector: (selector: (nodes: Record<string, never>) => unknown) => selector({}), useChatNodesSnapshot: () => ({}), useChatNodeReader: () => () => undefined, useNodesSelector: () => 0, chatLabel: () => '' };
});
vi.mock('../../state/prefs', async () => { const actual = await vi.importActual<typeof import('../../state/prefs')>('../../state/prefs'); return { ...actual, usePrefs: () => ({ prefs: { ...actual.DEFAULT_PREFS, sidebarCollapsed: state.sidebarCollapsed }, setPref: vi.fn() }) }; });
vi.mock('./useLinkOpening', () => ({ useLinkOpening: () => {} }));
vi.mock('./useTerminalColors', () => ({ useTerminalColors: () => ({}) }));
vi.mock('./Topbar', () => ({ default: () => null }));
vi.mock('./Sidebar', () => ({ default: () => null }));
vi.mock('./WarmFailedBanner', () => ({ default: () => null }));
vi.mock('./ShellNotices', () => ({ default: () => null }));
vi.mock('./pages/Home', () => ({ default: () => null }));
vi.mock('./pages/Dashboard', () => ({ default: () => null }));
vi.mock('../NewWorkspaceDialog', () => ({ default: () => null }));

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1400 });
});

// index.css styles the docked frame from this attribute instead of `:has(.terminal-sidebar…)` (PF-01).
describe('TerminalShell frame state', () => {
  it.each([false, true])('marks a docked sidebar collapsed=%s on the shell itself', (collapsed) => {
    state.sidebarCollapsed = collapsed;
    const { container } = render(<TerminalShell />);
    const frame = container.querySelector('.terminal-shell');
    expect(frame?.getAttribute('data-sidebar-layout')).toBe('docked');
    expect(frame?.hasAttribute('data-sidebar-collapsed')).toBe(collapsed);
  });
});
