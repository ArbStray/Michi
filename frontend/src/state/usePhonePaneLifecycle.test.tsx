import { renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Project } from './chatTypes';
import { usePhonePaneLifecycle } from './usePhonePaneLifecycle';

const state = vi.hoisted(() => ({
  panes: [] as string[], tabs: undefined as string[] | undefined, focused: 'a',
  project: null as Project | null, close: vi.fn(), open: vi.fn(),
}));
vi.mock('./chatStore', async importOriginal => ({
  ...await importOriginal<typeof import('./chatStore')>(),
  useChatProjects: () => ({ activeProject: state.project }),
  useChatPanes: () => ({ openPanes: state.panes, tabPanes: state.tabs, focusedPane: state.focused }),
  useChatActions: () => ({ closePane: state.close, openPane: state.open }),
}));

beforeEach(() => {
  state.panes = ['a', 'b', 'c', 'd', 'e', 'f']; state.tabs = undefined; state.focused = 'a';
  state.close.mockReset(); state.open.mockReset();
  state.project = { id: 'p', activeTreeId: 'tree', name: 'P', createdAt: 1, chatIds: [...state.panes, 'g', 'other'],
    trees: [{ id: 'tree', rootNodeId: 'a', createdAt: 1, lastActiveAt: 1 }, { id: 'other-tree', rootNodeId: 'other', createdAt: 1, lastActiveAt: 1 }],
    edges: ['b', 'c', 'd', 'e', 'f', 'g'].map(target => ({ source: 'a', target })),
  };
});

it('enforces the budget without a menu or Dashboard, but never on desktop', () => {
  const view = renderHook(({ phone }) => usePhonePaneLifecycle(phone), { initialProps: { phone: false } });
  state.panes = [...state.panes, 'g', 'other'];
  view.rerender({ phone: false });
  expect(state.close).not.toHaveBeenCalled();
  view.rerender({ phone: true });
  expect(state.close.mock.calls).toEqual([['b', 'phone-budget'], ['c', 'phone-budget']]);
});

it('budgets every tab in single-page mode and restores the root after the last pane closes', () => {
  state.tabs = [...state.panes, 'g']; state.panes = ['a'];
  const view = renderHook(() => usePhonePaneLifecycle(true));
  expect(state.close.mock.calls).toEqual([['b', 'phone-budget']]);
  state.tabs = []; state.panes = [];
  view.rerender();
  expect(state.open).toHaveBeenCalledWith('a');
});

it('does not open a root for an initially empty slot or a newly selected empty tree', () => {
  state.panes = [];
  const view = renderHook(() => usePhonePaneLifecycle(true));
  expect(state.open).not.toHaveBeenCalled();
  state.panes = ['a']; view.rerender();
  state.project = { ...state.project!, activeTreeId: 'other-tree' }; state.panes = [];
  view.rerender();
  expect(state.open).not.toHaveBeenCalled();
});

it.each([['a', 'c'], ['pane:review:chat:b', 'a']])('protects an outside Review from being closed with its chat (focus %s)', (focused, closed) => {
  state.panes = ['a', 'b', 'c', 'd', 'e', 'f', 'pane:review:chat:b'];
  state.focused = focused;
  renderHook(() => usePhonePaneLifecycle(true));
  expect(state.close.mock.calls).toEqual([[closed, 'phone-budget']]);
});

it('does not treat unowned panes as tree branches when no tree is active', () => {
  state.project = { ...state.project!, activeTreeId: null };
  state.panes = ['review', 'terminal', 'page', 'run', 'files', 'browser', 'other'];
  renderHook(() => usePhonePaneLifecycle(true));
  expect(state.close).not.toHaveBeenCalled();
});
