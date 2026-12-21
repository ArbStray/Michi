import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetBotModeShownForTests, showInBotMode } from '../bots/botModeShown';
import { resetCompanionPanelForTests } from '../companion/companionPanel';
import { resetCompanionStoreForTests } from '../companion/companionStore';
import { setDashboardUncovered, setPageUncovered, setPanePresenceDashboardVisible } from '../panePresenceVisibility';
import {
  PANE_STRIP_SETTLE_MS, isNodeSeenInWindow, isNodeShownInWindow, isPaneSeenInWindow, isPaneShownInWindow,
  useNodeShownInWindow, useSurfaceShownNodeIds, watchPaneStrip,
} from './targetVisibility';

function box(left: number, width: number): DOMRect {
  return { left, right: left + width, width, top: 0, bottom: 100, height: 100, x: left, y: 0, toJSON: () => ({}) } as DOMRect;
}

/** A Dashboard strip 1000px wide holding the given panes. */
function paintStrip(panes: Array<{ id: string; left?: number; width?: number; hidden?: boolean }>): void {
  const strip = document.createElement('div');
  strip.setAttribute('data-pane-strip', '');
  strip.getBoundingClientRect = () => box(0, 1000);
  for (const pane of panes) {
    const wrapper = document.createElement('div');
    wrapper.dataset.nodeId = pane.id;
    if (pane.hidden) wrapper.setAttribute('aria-hidden', 'true');
    wrapper.getBoundingClientRect = () => box(pane.left ?? 0, pane.width ?? 500);
    strip.appendChild(wrapper);
  }
  document.body.appendChild(strip);
}

/** A conversation's pane as TPane renders it. */
function conversation(nodeId: string): HTMLElement {
  const pane = document.createElement('div');
  pane.className = 'terminal-pane';
  pane.dataset.nodeId = nodeId;
  return pane;
}

/**
 * Bot mode on a desktop as BotMode.tsx lays it out: a strip 1000px wide of
 * panes (the main chat first), and the right panel showing a task's session.
 */
function paintBotMode({ panes, panel }: { panes: Array<{ id: string; left?: number; width?: number }>; panel?: string }): HTMLElement {
  const strip = document.createElement('div');
  strip.getBoundingClientRect = () => box(0, 1000);
  panes.forEach((pane, index) => {
    const section = document.createElement('section');
    section.dataset.botPane = index === 0 ? 'main' : `w/db/${pane.id}`;
    section.getBoundingClientRect = () => box(pane.left ?? 0, pane.width ?? 500);
    section.appendChild(conversation(pane.id));
    strip.appendChild(section);
  });
  document.body.appendChild(strip);
  if (panel) {
    const aside = document.createElement('aside');
    aside.dataset.botPanel = 'task';
    aside.getBoundingClientRect = () => box(1000, 420);
    aside.appendChild(conversation(panel));
    document.body.appendChild(aside);
  }
  return strip;
}

/** Bot mode's phone stack: one page per conversation, only the last shown. */
function paintBotPages(ids: readonly string[]): void {
  ids.forEach((id, index) => {
    const page = document.createElement('div');
    page.dataset.botPage = index === 0 ? 'chat' : 'task';
    page.getBoundingClientRect = () => box(0, 390);
    if (index < ids.length - 1) {
      page.setAttribute('aria-hidden', 'true');
      page.setAttribute('inert', '');
    }
    page.appendChild(conversation(id));
    document.body.appendChild(page);
  });
}

beforeEach(() => {
  setPanePresenceDashboardVisible(true);
  resetCompanionStoreForTests();
  resetCompanionPanelForTests();
  resetBotModeShownForTests();
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
  setPanePresenceDashboardVisible(false);
  setDashboardUncovered(false);
  setPageUncovered(false);
  resetCompanionStoreForTests();
  resetCompanionPanelForTests();
  resetBotModeShownForTests();
});

describe('target visibility in this window', () => {
  it('needs the Dashboard page and the pane open in the active layout', () => {
    expect(isPaneShownInWindow('a', ['a'])).toBe(true);
    expect(isPaneShownInWindow('a', ['b'])).toBe(false);
    setPanePresenceDashboardVisible(false);
    expect(isPaneShownInWindow('a', ['a'])).toBe(false);
  });

  it('trusts the painted strip: hidden or scrolled-away panes are not shown', () => {
    paintStrip([
      { id: 'on', left: 0 },
      { id: 'mostly-on', left: 700 },
      { id: 'mostly-away', left: 750 },
      { id: 'away', left: 1200 },
      { id: 'phone-hidden', hidden: true },
      { id: 'wide', left: -200, width: 1400 },
    ]);
    const open = ['on', 'mostly-on', 'mostly-away', 'away', 'phone-hidden', 'wide', 'unpainted'];
    // 60% of a pane inside the strip counts, as Dashboard's own paneOnScreen.
    expect(open.filter((id) => isPaneShownInWindow(id, open))).toEqual(['on', 'mostly-on', 'wide', 'unpainted']);
    // Without the layout's pane list (a server-decided notice), only what the strip paints.
    expect(open.filter((id) => isPaneShownInWindow(id))).toEqual(['on', 'mostly-on', 'wide']);
    setPanePresenceDashboardVisible(false);
    expect(open.filter((id) => isPaneShownInWindow(id))).toEqual([]);
  });

  it('for a saved view mark, needs the Dashboard uncovered and the pane laid out on screen', () => {
    paintStrip([
      { id: 'on', left: 0 },
      { id: 'away', left: 1200 },
      { id: 'phone-hidden', hidden: true },
      { id: 'unmeasured', width: 0 },
    ]);
    const open = ['on', 'away', 'phone-hidden', 'unmeasured', 'unpainted'];
    expect(open.filter((id) => isPaneSeenInWindow(id, open)), 'something lies over the Dashboard').toEqual([]);
    setDashboardUncovered(true);
    // Unlike isPaneShownInWindow, a pane not laid out yet does not count.
    expect(open.filter((id) => isPaneSeenInWindow(id, open))).toEqual(['on']);
    expect(isPaneSeenInWindow('on', ['away']), 'not open in the active layout').toBe(false);

    const confirm = document.createElement('div');
    confirm.setAttribute('aria-modal', 'true');
    document.body.appendChild(confirm);
    expect(isPaneSeenInWindow('on', open), 'a modal the shell does not own lies over it').toBe(false);
    confirm.setAttribute('aria-hidden', 'true');
    expect(isPaneSeenInWindow('on', open), 'the modal is on its way out').toBe(true);
  });

  it('counts a conversation the assistant panel shows, whatever the Dashboard shows', () => {
    setPanePresenceDashboardVisible(false);
    expect(isNodeShownInWindow('n-sys', [])).toBe(false);
    resetCompanionStoreForTests({
      assistant: {
        status: 'ready',
        info: { nodeId: 'n-sys', workspaceId: 'sys', treeId: 't-sys', settings: { runtimeId: 'claude', modelId: null, reasoning: null }, supportedRuntimes: ['claude'] },
        error: null,
      },
    });
    // Loaded but closed, or open on Today, the panel does not show the conversation.
    expect(isNodeShownInWindow('n-sys', [])).toBe(false);
    resetCompanionPanelForTests({ open: true, tab: 'today' });
    expect(isNodeShownInWindow('n-sys', [])).toBe(false);
    resetCompanionPanelForTests({ open: true, tab: 'chat' });
    expect(isNodeShownInWindow('n-sys', [])).toBe(true);
  });
});

describe('a conversation Bot mode shows', () => {
  beforeEach(() => {
    // The Bots area is the current page: the Dashboard is not up.
    setPanePresenceDashboardVisible(false);
  });

  it('counts while Bot mode has it up: the main chat, a promoted pane, the task session in the panel', () => {
    paintBotMode({ panes: [{ id: 'main' }, { id: 'beside', left: 500 }], panel: 'session' });
    const ids = ['main', 'beside', 'session'];
    expect(ids.filter((id) => isNodeShownInWindow(id, [])), 'painted, but Bot mode has not named them').toEqual([]);
    const leave = ids.map(showInBotMode);
    expect(ids.filter((id) => isNodeShownInWindow(id, []))).toEqual(ids);
    // Without the layout's pane list (a server-decided notice) too.
    expect(ids.filter((id) => isNodeShownInWindow(id))).toEqual(ids);
    expect(isNodeShownInWindow('elsewhere', [])).toBe(false);
    // The Bots area left for another page: its conversations unmount.
    leave.forEach((gone) => gone());
    expect(ids.filter((id) => isNodeShownInWindow(id, []))).toEqual([]);
  });

  it('does not count a pane its strip keeps scrolled away, as the Dashboard strip does not', () => {
    paintBotMode({ panes: [{ id: 'main', left: -400 }, { id: 'mostly-on', left: 100 }, { id: 'away', left: 900 }], panel: 'session' });
    const ids = ['main', 'mostly-on', 'away', 'session'];
    ids.forEach(showInBotMode);
    // 60% of a pane inside the strip counts; the panel is not in the strip.
    expect(ids.filter((id) => isNodeShownInWindow(id, []))).toEqual(['mostly-on', 'session']);
  });

  it('counts only the top page of a phone stack', () => {
    paintBotPages(['main', 'under', 'top']);
    // A page under the top one is hidden and inert, whatever was named for it.
    ['main', 'under', 'top'].forEach(showInBotMode);
    expect(['main', 'under', 'top'].filter((id) => isNodeShownInWindow(id, []))).toEqual(['top']);
  });

  it('counts one it has up before there is a layout to measure', () => {
    showInBotMode('unpainted');
    expect(isNodeShownInWindow('unpainted', [])).toBe(true);
  });

  it('for a saved view mark, needs the page uncovered and the conversation laid out on screen', () => {
    paintBotMode({ panes: [{ id: 'main' }, { id: 'away', left: 1200 }, { id: 'unmeasured', width: 0 }], panel: 'session' });
    const ids = ['main', 'away', 'unmeasured', 'session', 'unpainted'];
    ids.forEach(showInBotMode);
    expect(ids.filter((id) => isNodeSeenInWindow(id, [])), 'something lies over the page').toEqual([]);
    // The Dashboard's own flag says nothing about the Bots area.
    setDashboardUncovered(true);
    expect(ids.filter((id) => isNodeSeenInWindow(id, []))).toEqual([]);
    setPageUncovered(true);
    // Unlike isNodeShownInWindow, one not laid out yet does not count.
    expect(ids.filter((id) => isNodeSeenInWindow(id, []))).toEqual(['main', 'session']);
    expect(isNodeSeenInWindow('elsewhere', []), 'Bot mode does not have it up').toBe(false);

    const confirm = document.createElement('div');
    confirm.setAttribute('aria-modal', 'true');
    document.body.appendChild(confirm);
    expect(isNodeSeenInWindow('main', []), 'a modal the shell does not own lies over it').toBe(false);
  });

  it('keeps the Dashboard pane rule for a saved view mark', () => {
    setPanePresenceDashboardVisible(true);
    paintStrip([{ id: 'on', left: 0 }, { id: 'away', left: 1200 }]);
    setDashboardUncovered(true);
    expect(['on', 'away'].filter((id) => isNodeSeenInWindow(id, ['on', 'away']))).toEqual(['on']);
  });

  it('looks again after Bot mode\u2019s strip scrolls', () => {
    vi.useFakeTimers();
    const strip = paintBotMode({ panes: [{ id: 'main' }] });
    const look = vi.fn();
    const stop = watchPaneStrip(look);
    vi.advanceTimersByTime(2_000);
    look.mockClear();
    strip.dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(PANE_STRIP_SETTLE_MS);
    expect(look).toHaveBeenCalledTimes(1);
    stop();
    strip.dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(PANE_STRIP_SETTLE_MS);
    expect(look).toHaveBeenCalledTimes(1);
  });

  it('gives a component a new rule when Bot mode shows or lets go of a conversation, or its strip moves', () => {
    vi.useFakeTimers();
    const strip = paintBotMode({ panes: [{ id: 'main' }, { id: 'beside', left: 500 }] });
    const beside = strip.children[1] as HTMLElement;
    const none: readonly string[] = [];
    const hook = renderHook(() => useNodeShownInWindow(none));
    const first = hook.result.current;
    expect(first('beside')).toBe(false);

    let leave = () => {};
    act(() => { leave = showInBotMode('beside'); });
    const shown = hook.result.current;
    expect(shown).not.toBe(first);
    expect(shown('beside')).toBe(true);

    beside.getBoundingClientRect = () => box(900, 500);
    act(() => {
      strip.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(PANE_STRIP_SETTLE_MS);
    });
    const scrolled = hook.result.current;
    expect(scrolled).not.toBe(shown);
    expect(scrolled('beside')).toBe(false);

    beside.getBoundingClientRect = () => box(500, 500);
    act(() => {
      strip.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(PANE_STRIP_SETTLE_MS);
    });
    expect(hook.result.current('beside')).toBe(true);
    const before = hook.result.current;
    act(() => leave());
    expect(hook.result.current).not.toBe(before);
    expect(hook.result.current('beside')).toBe(false);
    hook.unmount();
  });

  it('lists what the Companion panel and Bot mode show on screen, for completions seen', () => {
    vi.useFakeTimers();
    const strip = paintBotMode({ panes: [{ id: 'main' }, { id: 'away', left: 900 }], panel: 'session' });
    const hook = renderHook(() => useSurfaceShownNodeIds());
    expect(hook.result.current).toEqual([]);
    act(() => { ['main', 'away', 'session'].forEach(showInBotMode); });
    expect(hook.result.current).toEqual(['main', 'session']);

    (strip.children[1] as HTMLElement).getBoundingClientRect = () => box(500, 500);
    act(() => {
      strip.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(PANE_STRIP_SETTLE_MS);
    });
    expect(hook.result.current).toEqual(['main', 'away', 'session']);

    act(() => {
      resetCompanionStoreForTests({
        assistant: {
          status: 'ready',
          info: { nodeId: 'n-sys', workspaceId: 'sys', treeId: 't-sys', settings: { runtimeId: 'claude', modelId: null, reasoning: null }, supportedRuntimes: ['claude'] },
          error: null,
        },
      });
      resetCompanionPanelForTests({ open: true, tab: 'chat' });
    });
    expect(hook.result.current).toEqual(['n-sys', 'main', 'away', 'session']);
    act(() => { resetBotModeShownForTests(); });
    expect(hook.result.current).toEqual(['n-sys']);
    hook.unmount();
  });
});
