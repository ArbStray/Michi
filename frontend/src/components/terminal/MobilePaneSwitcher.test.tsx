import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import type { TerminalListResponse } from 'michi-shared';
import type { ChatNodeState, Project } from '../../state/chatTypes';
import type { PaneItem } from '../../state/paneItems';
import { MobilePaneSwitcher } from './MobilePaneSwitcher';
import { usePhonePaneLifecycle } from '../../state/usePhonePaneLifecycle';

const state = vi.hoisted(() => ({
  work: null as { total: number; restrictedCount: number; nodeId: string } | null,
  project: null as Project | null, nodes: {} as Record<string, ChatNodeState>,
  panes: [] as string[], items: {} as Record<string, PaneItem>, focused: 'root', open: vi.fn(), focus: vi.fn(), close: vi.fn(),
  launcher: vi.fn(), activate: vi.fn(), list: vi.fn(), review: vi.fn(), terminal: vi.fn(), branch: vi.fn(),
  electron: null as { listDirectory?: () => void } | null, tabs: undefined as string[] | undefined,
}));
vi.mock('../../lib/electronBridge', () => ({ getElectron: () => state.electron }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('../../services/api/terminals', () => ({ listTerminals: state.list }));
vi.mock('../../state/chatStore', async importOriginal => {
  const actual = await importOriginal<typeof import('../../state/chatStore')>();
  return { ...actual, useChatProjects: () => ({ activeProject: state.project }),
    useChatPanes: () => ({ openPanes: state.panes, tabPanes: state.tabs, focusedPane: state.focused, paneItems: state.items }),
    useChatActions: () => ({ openPane: state.open, focusPane: state.focus, closePane: state.close,
      openLauncherPane: state.launcher, activateLauncherPane: state.activate,
      openReviewPane: state.review, openTerminalPane: state.terminal, createBlankChild: state.branch }),
    useChatNodeReader: () => (id: string) => state.nodes[id],
    useStructuralSelector: (selector: (nodes: typeof state.nodes) => unknown) => selector(state.nodes),
  };
});
const menuProps = { title: 'root', titlePaneId: 'root', page: 'dashboard' as const, onNav: vi.fn(), workspaceControls: true,
  digestEnabled: true, unreadDigest: true, artifactsAsPages: false, toggleArtifacts: vi.fn() };
vi.mock('./backgroundWork/BackgroundWorkButton', () => ({ useBackgroundWorkIndicator: () => state.work }));
beforeEach(() => {
  state.work = null;
  state.open.mockReset(); state.focus.mockReset(); state.close.mockReset(); state.focused = 'root'; state.items = {};
  state.launcher.mockReset().mockReturnValue('pane:launcher:1');
  state.activate.mockReset().mockImplementation(async (id: string) => id);
  state.review.mockReset().mockReturnValue('pane:review:1'); state.terminal.mockReset().mockReturnValue('pane:terminal:1');
  state.branch.mockReset().mockResolvedValue('new-branch'); state.electron = null; state.tabs = undefined;
  state.list.mockReset().mockResolvedValue({ available: true, terminals: [] } satisfies TerminalListResponse);
  vi.mocked(toast.error).mockReset();
  state.panes = ['root', 'child'];
  state.nodes = Object.fromEntries(['root', 'child', 'closed', 'other', 'deleted'].map(id => [id, {
    nodeId: id, title: id, projectId: 'p', kind: 'chat', chatId: null, messages: [], followUps: [], status: 'idle',
    ...(id === 'deleted' ? { deletedAt: 1 } : {}),
  }])) as typeof state.nodes;
  state.project = { id: 'p', name: 'Test', chatIds: Object.keys(state.nodes), createdAt: 1, activeTreeId: 't',
    trees: [{ id: 't', rootNodeId: 'root', createdAt: 1, lastActiveAt: 1 }, { id: 'other-tree', rootNodeId: 'other', createdAt: 1, lastActiveAt: 1 }],
    edges: [{ source: 'root', target: 'child' }, { source: 'child', target: 'closed' }, { source: 'root', target: 'deleted' }, { source: 'root', target: 'other', kind: 'link' }],
  };
});

it('lists indented titles from the active tree, ignores links and deleted branches, and reopens a closed pane', () => {
  render(<MobilePaneSwitcher {...menuProps} />);
  fireEvent.click(screen.getByRole('button', { name: 'Switch pane or view, root' }));
  const list = screen.getByRole('dialog', { name: 'Branches and panes' });
  expect(Array.from(list.querySelectorAll('.mobile-pane-row')).map(row => row.textContent)).toEqual(['root', 'child', 'closed']);
  expect(within(list).getByRole('button', { name: 'closed' }).style.getPropertyValue('--pane-depth')).toBe('2');
  expect(within(list).getByRole('button', { name: 'root' }).getAttribute('aria-current')).toBe('page');
  fireEvent.click(within(list).getByRole('button', { name: 'closed' }));
  expect(state.open).toHaveBeenCalledWith('closed');
  expect(screen.queryByRole('navigation')).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Switch pane or view, root' }));
});

it('keeps blank branches reachable after their panes close', () => {
  const blank = (nodeId: string) => ({ nodeId, projectId: 'p', kind: 'chat', chatId: null, parentNodeId: 'root', messages: [], followUps: [], status: 'idle' }) as ChatNodeState;
  state.nodes = { ...state.nodes, blank: blank('blank'), shown: blank('shown') };
  state.project = { ...state.project!, chatIds: [...state.project!.chatIds, 'blank', 'shown'],
    edges: [...state.project!.edges, { source: 'root', target: 'blank' }, { source: 'root', target: 'shown' }] };
  state.panes = ['root', 'child', 'shown'];
  render(<MobilePaneSwitcher {...menuProps} />);
  fireEvent.click(screen.getByRole('button', { name: 'Switch pane or view, root' }));
  const list = screen.getByRole('dialog', { name: 'Branches and panes' });
  expect(Array.from(list.querySelectorAll('.mobile-pane-row')).map(row => row.textContent)).toEqual(['root', 'child', 'closed', 'New branch', 'New branch']);
  expect(within(list).getAllByRole('button', { name: 'New branch' }).map(row => row.style.getPropertyValue('--pane-depth'))).toEqual(['1', '1']);
});

it('lists a Bot’s conversation only while its pane is open (owner 2026-12-18)', () => {
  const bot = (nodeId: string) => ({ ...state.nodes.child, nodeId, title: nodeId, botId: 'bot-1' }) as ChatNodeState;
  state.nodes = { ...state.nodes, 'bot-closed': bot('bot-closed'), 'bot-open': bot('bot-open') };
  state.project = { ...state.project!, chatIds: [...state.project!.chatIds, 'bot-closed', 'bot-open'],
    edges: [...state.project!.edges, { source: 'root', target: 'bot-closed' }, { source: 'root', target: 'bot-open' }] };
  state.panes = ['root', 'child', 'bot-open'];
  render(<MobilePaneSwitcher {...menuProps} />);
  fireEvent.click(screen.getByRole('button', { name: 'Switch pane or view, root' }));
  const list = screen.getByRole('dialog', { name: 'Branches and panes' });
  expect(Array.from(list.querySelectorAll('.mobile-pane-row')).map(row => row.textContent)).toEqual(['root', 'child', 'closed', 'bot-open']);
});

it('opens with a single pane and shows the count when another chat opens', () => {
  state.project = { ...state.project!, edges: [] };
  state.panes = ['root'];
  const view = render(<MobilePaneSwitcher {...menuProps} />);
  const trigger = screen.getByRole('button', { name: 'Switch pane or view, root' });
  expect(trigger.textContent).toBe('root');
  fireEvent.click(trigger);
  expect(screen.queryByRole('button', { name: 'Close root' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Artifacts' }));
  expect(menuProps.toggleArtifacts).toHaveBeenCalled();
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  state.panes = ['root', 'child'];
  view.rerender(<MobilePaneSwitcher {...menuProps} />);
  expect(trigger.textContent).toBe('root2');
});

it('opens background work for the counted chat and shows its restricted count', () => {
  state.work = { total: 3, restrictedCount: 2, nodeId: 'child' };
  const onWork = vi.fn();
  window.addEventListener('michi:open-background-work', onWork, { once: true });
  render(<MobilePaneSwitcher {...menuProps} />);
  const trigger = screen.getByRole('button', { name: 'Switch pane or view, root' });
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('button', { name: /Background work.*3.*Restricted 2/ }));
  expect(onWork.mock.calls[0][0].detail).toEqual({ nodeId: 'child' });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
});

it('keeps a working dot on the trigger while a pane other than the focused one streams', () => {
  const { rerender } = render(<MobilePaneSwitcher {...menuProps} />);
  const trigger = screen.getByRole('button', { name: 'Switch pane or view, root' });
  expect(trigger.dataset.working).toBeUndefined();
  state.nodes = { ...state.nodes, child: { ...state.nodes.child, status: 'streaming' } };
  rerender(<MobilePaneSwitcher {...menuProps} />);
  expect(trigger.dataset.working).toBe('true');
  // The focused pane streaming is already on screen: no dot for it.
  state.nodes = { ...state.nodes, child: { ...state.nodes.child, status: 'idle' }, root: { ...state.nodes.root, status: 'streaming' } };
  rerender(<MobilePaneSwitcher {...menuProps} />);
  expect(trigger.dataset.working).toBeUndefined();
});

it('focuses existing panes, supports keyboard navigation and dismisses outside', () => {
  render(<MobilePaneSwitcher {...menuProps} />);
  const trigger = screen.getByRole('button', { name: 'Switch pane or view, root' });
  fireEvent.click(trigger);
  expect(document.activeElement?.textContent).toBe('root');
  fireEvent.keyDown(document, { key: 'ArrowDown' });
  expect(document.activeElement?.textContent).toBe('child');
  fireEvent.click(document.activeElement!);
  expect(state.focus).toHaveBeenCalledWith('child');
  fireEvent.click(trigger); fireEvent.keyDown(document, { key: 'Escape' });
  expect(document.activeElement).toBe(trigger);
  expect(screen.queryByRole('navigation')).toBeNull();
  fireEvent.click(trigger); fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('navigation')).toBeNull();
});

it('fades the closed list out as an inert ghost and returns focus at once', async () => {
  render(<MobilePaneSwitcher {...menuProps} />);
  const trigger = screen.getByRole('button', { name: 'Switch pane or view, root' });
  fireEvent.click(trigger);
  const list = screen.getByRole('dialog', { name: 'Branches and panes' });
  fireEvent.keyDown(document, { key: 'Escape' });
  // Not a layer any more (no role for escapeLayers, no taps, no focus), but
  // still on screen for its 110ms exit.
  expect(document.activeElement).toBe(trigger);
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(list.isConnected).toBe(true);
  expect(list.getAttribute('role')).toBeNull();
  expect(list.getAttribute('aria-hidden')).toBe('true');
  expect(list.hasAttribute('inert')).toBe(true);
  await waitFor(() => expect(list.isConnected).toBe(false));
});

it('keeps non-chat panes reachable and closes the list when the active tree changes', () => {
  state.panes.push('terminal');
  state.items.terminal = { id: 'terminal', kind: 'terminal', title: 'Build shell' } as PaneItem;
  const { rerender } = render(<MobilePaneSwitcher {...menuProps} />);
  fireEvent.click(screen.getByRole('button', { name: 'Switch pane or view, root' }));
  fireEvent.click(screen.getByRole('button', { name: 'Build shell' }));
  expect(state.focus).toHaveBeenCalledWith('terminal');
  fireEvent.click(screen.getByRole('button', { name: 'Switch pane or view, root' }));
  state.project = { ...state.project!, activeTreeId: 'other-tree' }; state.panes = ['other'];
  rerender(<MobilePaneSwitcher {...menuProps} />);
  expect(screen.queryByRole('navigation')).toBeNull();
  expect(screen.getByRole('button', { name: 'Switch pane or view, root' }).getAttribute('aria-expanded')).toBe('false');
});

describe('new branch motion', () => {
  const animate = vi.fn();
  const flights = () => document.body.querySelectorAll('.mobile-branch-flight');
  const addBranch = (id: string, createdAt?: number) => {
    state.nodes = { ...state.nodes, [id]: { ...state.nodes.child, nodeId: id, title: id } };
    state.project = { ...state.project!, chatIds: [...state.project!.chatIds, id], edges: [...state.project!.edges, { source: 'root', target: id, createdAt }] };
  };
  beforeEach(() => {
    animate.mockReset();
    animate.mockImplementation(() => ({ cancel: vi.fn(), onfinish: null }));
    Element.prototype.animate = animate;
  });
  afterEach(() => {
    delete (Element.prototype as Partial<Element>).animate;
    delete document.documentElement.dataset.reduceMotion;
  });

  it('flies a background branch from the last tap to the switcher, which then pulses', () => {
    const { rerender } = render(<MobilePaneSwitcher {...menuProps} />);
    const trigger = screen.getByRole('button', { name: 'Switch pane or view, root' });
    // jsdom has no PointerEvent, so fireEvent.pointerDown would drop the coordinates.
    fireEvent(document.body, new MouseEvent('pointerdown', { bubbles: true, clientX: 120, clientY: 700 }));
    addBranch('tangent', Date.now());
    rerender(<MobilePaneSwitcher {...menuProps} />);
    expect(flights()).toHaveLength(1);
    const flight = animate.mock.results[0].value as { onfinish: (() => void) | null };
    expect(animate.mock.contexts[0]).toBe(flights()[0]);
    expect((animate.mock.calls[0][0] as Keyframe[])[0].transform).toContain('translate(120px, 700px)');
    act(() => flight.onfinish?.());
    expect(flights()).toHaveLength(0);
    expect(animate.mock.contexts[1]).toBe(trigger.querySelector('.mobile-pane-icon'));
  });

  it('leaves foreground branches and reopened panes to the dashboard', () => {
    const { rerender } = render(<MobilePaneSwitcher {...menuProps} />);
    addBranch('opened', Date.now());
    state.focused = 'opened';
    rerender(<MobilePaneSwitcher {...menuProps} />);
    addBranch('restored');
    rerender(<MobilePaneSwitcher {...menuProps} />);
    expect(flights()).toHaveLength(0);
    expect(animate).not.toHaveBeenCalled();
  });

  it('plays nothing under reduced motion: no flight, no tint on the switcher', () => {
    document.documentElement.dataset.reduceMotion = 'on';
    const { rerender } = render(<MobilePaneSwitcher {...menuProps} />);
    addBranch('tangent', Date.now());
    rerender(<MobilePaneSwitcher {...menuProps} />);
    expect(flights()).toHaveLength(0);
    expect(animate).not.toHaveBeenCalled();
  });
});

it('keeps tree rows and their title free of close actions, with a separator before other panes', () => {
  state.panes.push('other', 'review');
  state.items.review = { id: 'review', kind: 'review', title: 'Review' } as PaneItem;
  render(<MobilePaneSwitcher {...menuProps} />);
  const trigger = screen.getByRole('button', { name: 'Switch pane or view, root' });
  fireEvent.contextMenu(trigger, { clientX: 10, clientY: 10 });
  expect(document.querySelector('[data-menu-item="close"]')).toBeNull();
  fireEvent.click(trigger);
  const list = screen.getByRole('dialog', { name: 'Branches and panes' });
  for (const name of ['root', 'child', 'closed']) {
    expect(within(list).queryByRole('button', { name: `Close ${name}` })).toBeNull();
    fireEvent.contextMenu(within(list).getByRole('button', { name }), { clientX: 10, clientY: 10 });
    expect(document.querySelector('[data-menu-item="close"]')).toBeNull();
  }
  expect(within(list).getByRole('separator').nextElementSibling?.textContent).toBe('other');
  fireEvent.click(within(list).getByRole('button', { name: 'Close other' }));
  expect(state.close).toHaveBeenCalledWith('other');
  expect(document.activeElement).toBe(within(list).getByRole('button', { name: 'closed' }));
  expect(screen.getByRole('navigation', { name: 'Branches and panes' })).toBeTruthy();
});

it('closes the last outside pane and lets the shell lifecycle restore the tree root', () => {
  state.panes = ['review']; state.focused = 'review';
  state.items.review = { id: 'review', kind: 'review', title: 'Review' } as PaneItem;
  function Shell() {
    usePhonePaneLifecycle(true);
    return <MobilePaneSwitcher {...menuProps} titlePaneId="review" />;
  }
  const view = render(<Shell />);
  const trigger = screen.getByRole('button', { name: 'Switch pane or view, root' });
  fireEvent.contextMenu(trigger);
  expect(screen.getByRole('menuitem', { name: 'Close others' }).getAttribute('aria-disabled')).toBe('true');
  fireEvent.keyDown(document, { key: 'Escape' });
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('button', { name: 'Close Review' }));
  expect(state.close).toHaveBeenCalledWith('review');
  state.panes = [];
  view.rerender(<Shell />);
  expect(state.open).toHaveBeenCalledWith('root');
});

describe('views and new panes', () => {
  const openMenu = async (props: Partial<typeof menuProps> = {}) => {
    const { unmount } = render(<MobilePaneSwitcher {...menuProps} {...props} />);
    const trigger = screen.getByRole('button', { name: 'Switch pane or view, root' });
    fireEvent.click(trigger);
    // The Terminal tile's answer from the backend.
    await act(async () => {});
    return { trigger, unmount, list: screen.getByRole('dialog', { name: 'Branches and panes' }) };
  };
  const tiles = (list: HTMLElement) => Array.from(list.querySelectorAll('.mobile-pane-tiles button')).map(tile => tile.getAttribute('aria-label') ?? tile.textContent);

  it.each([
    [{}, ['Review', 'Terminal', 'Artifacts', 'Digest']],
    [{ digestEnabled: false, artifactsAsPages: true }, ['Review', 'Terminal', 'Pages']],
  ])('offers Review, Terminal and Pages or Artifacts, then Digest only when it is on, and no Map (%o)', async (props, expected) => {
    const { list } = await openMenu(props);
    expect(tiles(list)).toEqual(expected);
    expect(within(list).queryByRole('button', { name: 'Map' })).toBeNull();
    expect(within(list).queryByRole('button', { name: 'New pane' })).toBeNull();
  });

  it.each([
    ['Review', () => state.review],
    ['Terminal', () => state.terminal],
  ] as const)('%s opens its pane directly, with no chooser, and closes the menu', async (label, action) => {
    const { trigger, list } = await openMenu();
    fireEvent.click(within(list).getByRole('button', { name: label }));
    expect(action()).toHaveBeenCalledTimes(1);
    expect(state.launcher).not.toHaveBeenCalled();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('branches off the focused chat at its last message, as ⇧⌘T does, with no chooser', async () => {
    state.nodes.root = { ...state.nodes.root, messages: [{ id: 'm1', role: 'user', text: 'q', toolCalls: [], createdAt: 1 }, { id: 'm2', role: 'assistant', text: 'a', toolCalls: [], createdAt: 2 }] } as ChatNodeState;
    const { trigger, list } = await openMenu();
    await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Blank branch' })); });
    expect(state.branch).toHaveBeenCalledWith('root', { anchorMessageId: 'm2' });
    expect(state.launcher).not.toHaveBeenCalled();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('branches off the tree root when the focused pane is not a chat', async () => {
    state.focused = 'pane:review:x'; state.items['pane:review:x'] = { id: 'pane:review:x', kind: 'review', title: 'Review' } as PaneItem;
    state.panes = ['root', 'pane:review:x'];
    const { list } = await openMenu();
    await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Blank branch' })); });
    expect(state.branch).toHaveBeenCalledWith('root', undefined);
  });

  it('says why a choice failed to open', async () => {
    state.branch.mockRejectedValue(new Error('No chat is available to branch from'));
    state.review.mockImplementation(() => { throw new Error('No active project'); });
    const first = await openMenu();
    await act(async () => { fireEvent.click(within(first.list).getByRole('button', { name: 'Blank branch' })); });
    expect(toast.error).toHaveBeenCalledWith('No chat is available to branch from');
    first.unmount();
    const again = await openMenu();
    fireEvent.click(within(again.list).getByRole('button', { name: 'Review' }));
    expect(toast.error).toHaveBeenCalledWith('No active project');
  });

  it('offers Files only where the app can list a local workspace\'s folders, through the chooser', async () => {
    const hidden = await openMenu();
    expect(within(hidden.list).queryByRole('button', { name: 'Files' })).toBeNull();
    hidden.unmount();
    state.electron = { listDirectory: vi.fn() };
    const { list, unmount } = await openMenu();
    expect(tiles(list)).toEqual(['Review', 'Terminal', 'Files', 'Artifacts', 'Digest']);
    fireEvent.click(within(list).getByRole('button', { name: 'Files' }));
    expect(state.launcher).toHaveBeenCalledTimes(1);
    expect(state.activate).toHaveBeenCalledWith('pane:launcher:1', 'files');
    unmount();
    state.project = { ...state.project!, backendConnectionId: 'remote' } as Project;
    const remote = await openMenu();
    expect(within(remote.list).queryByRole('button', { name: 'Files' })).toBeNull();
  });

  it.each([
    ['a terminal pane this window closed', () => { state.items['pane:terminal:old'] = { id: 'pane:terminal:old', kind: 'terminal', surfaceId: 's1', title: 'Terminal' } as PaneItem; }],
    ['a terminal the backend runs for another window', () => {
      state.list.mockResolvedValue({ available: true, terminals: [{ terminalId: 'other', instance: 'r', cwd: '/w', createdAt: 1, lastActiveAt: 1,
        exited: false, cols: 80, rows: 24, clients: { phone: 0, desktop: 1 } }] } satisfies TerminalListResponse);
    }],
  ])('opens the chooser from Terminal when there is %s to resume', async (_name, arrange) => {
    arrange();
    const { trigger, list } = await openMenu();
    fireEvent.click(within(list).getByRole('button', { name: 'Terminal' }));
    expect(state.launcher).toHaveBeenCalledTimes(1);
    expect(state.activate).not.toHaveBeenCalled();
    expect(state.terminal).not.toHaveBeenCalled();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('does not offer a terminal open as another tab to resume, in single-page mode', async () => {
    state.items['pane:terminal:tab'] = { id: 'pane:terminal:tab', kind: 'terminal', surfaceId: 's2', title: 'Terminal' } as PaneItem;
    state.tabs = ['root', 'child', 'pane:terminal:tab'];
    const { list } = await openMenu();
    // The tab's own row is also named Terminal; this is the tile.
    fireEvent.click(list.querySelector<HTMLButtonElement>('.mobile-pane-tiles button[aria-label="Terminal"]')!);
    expect(state.terminal).toHaveBeenCalledTimes(1);
    expect(state.launcher).not.toHaveBeenCalled();
  });

  it('opens the chooser from Terminal before the backend answers, which may say it is off or list terminals', async () => {
    state.list.mockReturnValue(new Promise<TerminalListResponse>(() => {}));
    const { trigger, list } = await openMenu();
    const terminal = within(list).getByRole('button', { name: 'Terminal' });
    expect(terminal.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(terminal);
    expect(state.launcher).toHaveBeenCalledTimes(1);
    expect(state.activate).not.toHaveBeenCalled();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it.each([
    { reason: 'phone-off', response: { available: false, reason: 'phone-off', terminals: [] }, copy: /Settings › Phone access › Terminal/ },
    { reason: 'unsupported', response: { available: false, reason: 'unsupported', message: 'Terminals could not start on this machine.', terminals: [] },
      copy: /^Terminals could not start on this machine\.$/ },
  ] satisfies Array<{ reason: string; response: TerminalListResponse; copy: RegExp }>)('keeps Terminal off and says why under the tiles ($reason)', async ({ response, copy }) => {
    state.list.mockResolvedValue(response);
    const { trigger, list } = await openMenu();
    const terminal = within(list).getByRole('button', { name: 'Terminal' });
    expect(terminal.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(terminal.getAttribute('aria-describedby')!)?.textContent).toBe('Off');
    expect(terminal.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(terminal);
    expect(within(list).getByRole('note').textContent).toMatch(copy);
    expect(terminal.getAttribute('aria-expanded')).toBe('true');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(state.launcher).not.toHaveBeenCalled();
    fireEvent.click(terminal);
    expect(within(list).queryByRole('note')).toBeNull();
  });

  it('leaves the assistant with Pages or Artifacts only, and asks no backend about terminals', async () => {
    const { list } = await openMenu({ workspaceControls: false });
    expect(tiles(list)).toEqual(['Artifacts']);
    expect(within(list).queryByRole('button', { name: 'Blank branch' })).toBeNull();
    expect(state.list).not.toHaveBeenCalled();
  });
});
