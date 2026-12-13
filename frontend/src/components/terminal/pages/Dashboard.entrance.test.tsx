import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  items: {} as Record<string, { id: string; kind: string }>,
  panes: ['n1', 'n2'],
  focused: 'n1' as string | null,
  prefs: { singlePaneContentWidth: null, defaultPaneWidth: 480, paneWidthMode: 'adaptive', reduceMotion: false },
}));

// Both threads were made a moment ago, so a guess from their age would play
// both entrances; only the pane the opening action marked may enter.
vi.mock('../../../state/chatStore', () => ({
  useOptionalChatNodeReader: () => undefined,
  useChatProjects: () => ({
    activeProject: { id: 'workspace-1', activeTreeId: 'tree-1', trees: [
      { id: 'tree-1', rootNodeId: 'n1', createdAt: Date.now(), lastActiveAt: Date.now() },
      { id: 'tree-2', rootNodeId: 'n2', createdAt: Date.now(), lastActiveAt: Date.now() },
    ] },
    agentStatus: {},
  }),
  useChatPanes: () => ({ openPanes: state.panes, focusedPane: state.focused, paneItems: state.items }),
  useChatActions: () => ({ closePane: vi.fn(), setPaneWidth: vi.fn() }),
  useOptionalChatActions: () => null,
  useStructuralSelector: (selector: (nodes: Record<string, unknown>) => unknown) => selector({}),
  shallowArrayEqual: <T,>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((value, index) => Object.is(value, b[index])),
}));
vi.mock('../../../state/agentDomain', () => ({
  useAgentDomain: () => ({ state: { runs: {}, eventsByRun: {}, interactionsByRun: {} }, loadRuns: vi.fn(async () => undefined), subscribeWorkspace: vi.fn(() => vi.fn()) }),
  useOptionalAgentDomain: () => null,
}));
vi.mock('../../../state/prefs', () => ({ usePrefs: () => ({ prefs: state.prefs }) }));
vi.mock('../../../services/api', () => ({ getAgentRunDetail: vi.fn(), getWebUploadCwd: vi.fn(), importWorkspaceFileUpload: vi.fn(), respondAgentRunInteraction: vi.fn() }));
vi.mock('../../../lib/electronBridge', () => ({ getElectron: () => null }));
vi.mock('../TPane', () => ({ default: ({ nodeId }: { nodeId: string }) => <div data-testid={`pane-${nodeId}`} /> }));

vi.mock('../PaneChooser', () => ({ default: () => null }));
vi.mock('../FilesPane', () => ({ default: () => null }));
import TerminalDashboard from './Dashboard';
import { markPaneEntrance } from '../paneMotion';

interface Played { element: HTMLElement; frames: Keyframe[]; options: KeyframeAnimationOptions }
let played: Played[] = [];
let stripWidth = 0;

const FADE = { frames: [{ opacity: 0 }, { opacity: 1 }], options: { duration: 120, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' } };
const strip = () => document.querySelector<HTMLElement>('[data-pane-strip]')!;
const pane = (id: string) => strip().querySelector<HTMLElement>(`:scope > [data-node-id="${id}"]`);
/** The panes whose content fades in, by the animations started on their entry surfaces. */
const fades = () => played.filter(({ element }) => element.classList.contains('pane-entry-surface'))
  .map(({ element, frames, options }) => ({ id: element.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId, frames, options }));
/** Animations on a track (a pane's wrapper): none may ever start. */
const trackMotion = () => played.filter(({ element }) => element.parentElement === strip() && element.dataset.nodeId !== undefined);
/** The strip's own clock: the scroll that reveals a pane that has just opened. */
const revealScrolls = () => played.filter(({ element }) => element === strip()).map(({ options }) => options);
const show = (view: ReturnType<typeof render>, panes: string[], focused: string | null) => {
  state.panes = panes;
  state.focused = focused;
  view.rerender(<TerminalDashboard />);
};

beforeEach(() => {
  played = [];
  stripWidth = 0;
  state.items = {};
  state.panes = ['n1', 'n2'];
  state.focused = 'n1';
  state.prefs = { singlePaneContentWidth: null, defaultPaneWidth: 480, paneWidthMode: 'adaptive', reduceMotion: false };
  HTMLElement.prototype.scrollTo = vi.fn();
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => stripWidth);
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } });
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  HTMLElement.prototype.animate = vi.fn(function (this: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions) {
    played.push({ element: this, frames, options });
    return Object.assign(new EventTarget(), {
      cancel: vi.fn(), onfinish: null, effect: { getComputedTiming: () => ({ progress: 0 }) },
    }) as unknown as Animation;
  }) as unknown as HTMLElement['animate'];
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.reduceMotion;
});

describe('Dashboard entrance at mount', () => {
  it('shows the panes already open settled, however new their threads are', () => {
    render(<TerminalDashboard />);
    expect(played).toEqual([]);
  });

  it('fades in once the pane the opening action marked, and the mark is used up', () => {
    markPaneEntrance('n1');
    const first = render(<TerminalDashboard />);
    expect([...new Set(fades().map(({ id }) => id))]).toEqual(['n1']);
    expect(fades()[0]).toMatchObject(FADE);
    first.unmount();
    played = [];
    render(<TerminalDashboard />);
    expect(played).toEqual([]);
  });
});

describe('opening and closing a pane (owner, 2026-12-08)', () => {
  it('opens a pane whole in that commit: only what it holds fades in, 120ms, and no track moves', () => {
    stripWidth = 1000;
    const view = render(<TerminalDashboard />);
    show(view, ['n1', 'n2', 'n3'], 'n3');
    expect(pane('n3')).not.toBeNull();
    expect(fades()).toEqual([{ id: 'n3', ...FADE }]);
    expect(trackMotion()).toEqual([]);
    // The wrapper is opaque from the first frame: the fade is on the surface inside it.
    expect(pane('n3')!.style.background).toBe('var(--term-pane-bg)');
    expect(pane('n3')!.querySelector('.pane-entry-surface')!.parentElement).toBe(pane('n3'));
  });

  it('closes a pane in that commit: it is out of the strip, with no fade and no slide', () => {
    stripWidth = 1000;
    const view = render(<TerminalDashboard />);
    show(view, ['n1'], 'n1');
    expect(pane('n2')).toBeNull();
    expect(strip().querySelectorAll(':scope > [data-node-id]')).toHaveLength(1);
    expect(pane('n1')!.hasAttribute('inert')).toBe(false);
    expect(played).toEqual([]);
  });

  it('keeps the content fade under reduced motion, and nothing else moves', () => {
    document.documentElement.dataset.reduceMotion = 'on';
    state.prefs = { ...state.prefs, reduceMotion: true };
    stripWidth = 1000;
    const view = render(<TerminalDashboard />);
    show(view, ['n1', 'n2', 'n3'], 'n3');
    expect(fades()).toEqual([{ id: 'n3', ...FADE }]);
    expect(played).toHaveLength(1);
    show(view, ['n1', 'n2'], 'n2');
    expect(pane('n3')).toBeNull();
    expect(played).toHaveLength(1);
  });

  it('scrolls the strip to a pane that has just opened over 220ms, and lands every other reveal at once', () => {
    stripWidth = 1000;
    state.prefs = { ...state.prefs, paneWidthMode: 'fixed' };
    const view = render(<TerminalDashboard />);
    // Three 480px panes overflow the 1000px strip: the new one is off its right edge.
    show(view, ['n1', 'n2', 'n3'], 'n3');
    expect(revealScrolls()).toEqual([{ duration: 220, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' }]);
    expect(trackMotion()).toEqual([]);
    // Closing it: the strip jumps to the pane that takes focus, with no clock.
    const jumps = vi.mocked(HTMLElement.prototype.scrollTo);
    jumps.mockClear();
    show(view, ['n1', 'n2'], 'n2');
    expect(jumps).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'instant' }));
    expect(revealScrolls()).toHaveLength(1);
  });
});

it('fades in a pane picked from a chooser with the same id exactly once', () => {
  document.dispatchEvent(new Event('pointerdown'));
  state.items = { n1: { id: 'n1', kind: 'launcher' } };
  const { rerender } = render(<TerminalDashboard />);
  state.items = { n1: { id: 'n1', kind: 'files' } };
  rerender(<TerminalDashboard />);
  rerender(<TerminalDashboard />);
  expect(fades()).toEqual([{ id: 'n1', ...FADE }]);
});
