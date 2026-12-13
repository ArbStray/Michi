import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PaneTabStrip from './PaneTabStrip';

const actions = vi.hoisted(() => ({ focusPane: vi.fn(), title: 'Alpha', status: 'idle' }));
vi.mock('../../state/chatStore', () => ({
  chatLabel: () => 'Untitled',
  shallowArrayEqual: (a: unknown[], b: unknown[]) => a.length === b.length && a.every((value, i) => value === b[i]),
  useChatActions: () => ({ focusPane: actions.focusPane, closePane: () => {}, reorderPane: () => {} }),
  useChatPanes: () => ({ tabPanes: ['a', 'b', 'c'], focusedPane: 'a', paneItems: {} }),
  useStructuralSelector: (select: (nodes: Record<string, unknown>) => unknown) => select({
    a: { nodeId: 'a', title: actions.title, status: actions.status },
    b: { nodeId: 'b', title: 'Beta' },
    c: { nodeId: 'c', title: 'Gamma' },
  }),
}));
vi.mock('../../state/closeOtherPanes', () => ({
  useCloseOtherPanes: () => ({ closeOtherPanes: () => {}, canCloseOtherPanes: () => true }),
}));
vi.mock('./PaneLauncher', () => ({ default: () => null }));

beforeEach(() => {
  actions.focusPane.mockClear();
  actions.title = 'Alpha';
  actions.status = 'idle';
  Element.prototype.scrollIntoView = vi.fn() as unknown as typeof Element.prototype.scrollIntoView;
});

describe('PaneTabStrip', () => {
  it('is one Tab stop whose arrows, Home and End select a pane and keep the focus on its tab', () => {
    render(<PaneTabStrip leftInset={0} />);
    const [alpha, beta, gamma] = screen.getAllByRole('tab');
    expect([alpha.tabIndex, beta.tabIndex, gamma.tabIndex]).toEqual([0, -1, -1]);

    alpha.focus();
    fireEvent.keyDown(alpha, { key: 'ArrowRight' });
    expect(actions.focusPane).toHaveBeenLastCalledWith('b');
    expect(document.activeElement).toBe(beta);
    fireEvent.keyDown(beta, { key: 'End' });
    expect(actions.focusPane).toHaveBeenLastCalledWith('c');
    expect(document.activeElement).toBe(gamma);
    fireEvent.keyDown(gamma, { key: 'ArrowRight' });
    expect(actions.focusPane).toHaveBeenLastCalledWith('a');
    fireEvent.keyDown(alpha, { key: 'ArrowLeft' });
    expect(actions.focusPane).toHaveBeenLastCalledWith('c');
    fireEvent.keyDown(gamma, { key: 'Home' });
    expect(actions.focusPane).toHaveBeenLastCalledWith('a');
    expect(document.activeElement).toBe(alpha);
  });
});

it('cross-fades the first title and keeps the live title layer for a rename', () => {
  actions.title = '';
  const view = <PaneTabStrip leftInset={0} />;
  const { rerender } = render(view);
  actions.title = 'Named';
  rerender(<PaneTabStrip leftInset={0} />);
  expect(screen.getByText('Untitled').closest('[aria-hidden="true"]')).toBeTruthy();
  const named = screen.getByText('Named');
  actions.title = 'Renamed';
  rerender(<PaneTabStrip leftInset={0} />);
  expect(screen.getByText('Renamed')).toBe(named);
});

it('keeps the outgoing chat glyph hidden from assistive technology while the running dot arrives', () => {
  const { rerender } = render(<PaneTabStrip leftInset={0} />);
  const tab = screen.getAllByRole('tab')[0];
  const glyph = tab.querySelector('svg');
  actions.status = 'streaming';
  rerender(<PaneTabStrip leftInset={0} />);
  expect(tab.querySelector('.term-dot-i--run')).toBeTruthy();
  expect(glyph?.isConnected).toBe(true);
  expect(glyph?.parentElement?.getAttribute('aria-hidden')).toBe('true');
});
