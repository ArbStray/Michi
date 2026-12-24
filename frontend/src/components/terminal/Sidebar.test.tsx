import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { motionValue } from 'motion/react';
import TerminalSidebar from './Sidebar';
import { ChatProvider } from '../../state/chatStore';
import { PrefsProvider } from '../../state/prefs';
import { clearRemoteRecoveryIssue, reportRemoteRecoveryFailure, REMOTE_RECOVERY_GRACE_MS } from '../../state/remoteRecovery';
import { OPEN_SETTINGS_SECTION_EVENT } from './scheduled/metaAgent/metaAgentNav';
import { usePhoneDrawerClose } from './sidebar/phoneDrawer';

// Profile is the drawer's bottom-nav destination these tests choose.
vi.mock('../../state/featureFlags', async (importOriginal) => ({ ...await importOriginal<typeof import('../../state/featureFlags')>(), PROFILE_PAGE_ENABLED: true }));

function wrap(ui: React.ReactElement) {
  return (
    <PrefsProvider>
      <ChatProvider>{ui}</ChatProvider>
    </PrefsProvider>
  );
}

describe('TerminalSidebar narrow drawer entry points', () => {
  it('closes the drawer before Search opens the palette', () => {
    const calls: string[] = [];
    render(
      wrap(
        <TerminalSidebar
          activePage="dashboard"
          workspaceReady
          onNav={() => {}}
          narrowMode
          narrowOverlayOpen
          onCloseOverlay={() => calls.push('close')}
          onOpenPalette={() => calls.push('palette')}
        />,
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(calls).toEqual(['close', 'palette']);
  });

  it('leaves for a choice that opens after the drawer is gone the way the shell leaves for any choice', () => {
    // A conversation row closes the drawer itself before it opens (useSidebarTreeController):
    // the shell's leave also closes what lies over the page, which a plain close keeps.
    const calls: string[] = [];
    function Row() {
      const close = usePhoneDrawerClose();
      return <button type="button" onClick={() => close?.()}>A conversation</button>;
    }
    render(
      wrap(
        <TerminalSidebar
          activePage="dashboard"
          onNav={() => {}}
          narrowMode
          narrowOverlayOpen
          areaContent={<Row />}
          onCloseOverlay={() => calls.push('close')}
          onOverlayLeave={() => calls.push('leave')}
        />,
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'A conversation' }));
    expect(calls).toEqual(['leave']);
  });

  it('shows the drawer\'s New thread beside Search and closes the drawer before starting the thread', () => {
    const calls: string[] = [];
    function Shell({ narrow, ready }: { narrow: boolean; ready: boolean }) {
      const [open, setOpen] = React.useState(true);
      return <TerminalSidebar
        activePage="dashboard"
        onNav={() => {}}
        narrowMode={narrow}
        narrowOverlayOpen={open}
        workspaceReady={ready}
        onOpenPalette={() => {}}
        onNewThread={() => calls.push('new thread')}
        onCloseOverlay={() => { calls.push('close'); setOpen(false); }}
      />;
    }
    const { rerender, container } = render(wrap(<Shell narrow ready={false} />));
    const button = screen.getByRole('button', { name: 'New thread' });
    expect(button.hasAttribute('disabled')).toBe(true);
    fireEvent.click(button);
    expect(calls).toEqual([]);

    rerender(wrap(<Shell narrow ready />));
    fireEvent.click(screen.getByRole('button', { name: 'New thread' }));
    expect(calls).toEqual(['close', 'new thread']);
    expect((container.querySelector('aside') as HTMLElement).dataset.parked).toBe('true');
  });
});

describe('TerminalSidebar row density', () => {
  const ROW_VARS = ['--sb-row-py', '--sb-row-pb', '--sb-conv-py', '--sb-conv-pb', '--sb-conv-my'];
  it.each([
    // Comfortable on the desktop (owner 2026-12-23): conversation rows 6 + 21px line + 7 with no margin, 34px apart.
    ['comfortable', false, ['7px', 'calc(var(--sb-row-py) + 1px)', '6px', '7px', '0px']],
    // Every other row, Compact, Airy and the phone drawer keep --sb-row-py; the rows fall back to it (conversationRowBlock).
    ['compact', false, ['4px', 'calc(var(--sb-row-py) + 1px)', '', '', '']],
    ['airy', false, ['8px', 'calc(var(--sb-row-py) + 1px)', '', '', '']],
    ['comfortable', true, ['7px', 'calc(var(--sb-row-py) + 1px)', '', '', '']],
    ['compact', true, ['4px', 'calc(var(--sb-row-py) + 1px)', '', '', '']],
    ['airy', true, ['8px', 'calc(var(--sb-row-py) + 1px)', '', '', '']],
  ] as const)('%s, phone drawer %s', (sidebarDensity, narrow, expected) => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ sidebarDensity }));
    try {
      const { container } = render(wrap(<TerminalSidebar activePage="dashboard" onNav={() => {}} narrowMode={narrow} narrowOverlayOpen={narrow} />));
      const aside = container.querySelector('aside') as HTMLElement;
      expect(ROW_VARS.map((name) => aside.style.getPropertyValue(name))).toEqual(expected);
    } finally {
      localStorage.removeItem('michi:v1:prefs');
    }
  });
});

describe('TerminalSidebar desktop New thread', () => {
  it('ends the view tabs row with the +, without the drawer\'s Search', () => {
    const onNewThread = vi.fn();
    const { container } = render(wrap(<TerminalSidebar activePage="dashboard" workspaceReady onNav={() => {}} onOpenPalette={() => {}} onNewThread={onNewThread} />));
    const bar = container.querySelector('.sidebar-view-bar') as HTMLElement;
    const button = within(bar).getByRole('button', { name: 'New thread' });
    // Last in the row, after the tabs; sidebar.css pads the row to 12px on this attribute.
    expect(bar.lastElementChild?.contains(button)).toBe(true);
    expect(bar.hasAttribute('data-new-thread')).toBe(true);
    expect(within(bar).queryByRole('button', { name: 'Search' })).toBeNull();
    fireEvent.click(button);
    expect(onNewThread).toHaveBeenCalledTimes(1);
  });

  it('takes the + out of reach while collapsed, where the top bar has it', async () => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ sidebarCollapsed: true }));
    try {
      const { container } = render(wrap(<TerminalSidebar activePage="dashboard" workspaceReady onNav={() => {}} onNewThread={() => {}} />));
      await act(async () => { await Promise.resolve(); });
      const aside = container.querySelector('aside') as HTMLElement;
      expect(aside.dataset.collapsed).toBe('true');
      // sidebar.css hides it at once on [data-collapsed], so the closing slide never shows two.
      expect(aside.querySelector('.sidebar-view-bar[data-new-thread] .sidebar-view-search')).not.toBeNull();
      expect(screen.queryByRole('button', { name: 'New thread' })).toBeNull();
    } finally {
      localStorage.removeItem('michi:v1:prefs');
    }
  });

  it('has no + where another area\'s sidebar shows, nor before the workspace is ready', () => {
    const { rerender } = render(wrap(<TerminalSidebar activePage="dashboard" workspaceReady={false} onNav={() => {}} onNewThread={() => {}} />));
    expect(screen.queryByRole('button', { name: 'New thread' })).toBeNull();
    rerender(wrap(<TerminalSidebar activePage="scheduled" workspaceReady areaContent={<div>Scheduled list</div>} onNav={() => {}} onNewThread={() => {}} />));
    expect(screen.getByText('Scheduled list')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New thread' })).toBeNull();
  });

  it('keeps the phone drawer\'s row without the desktop attribute', () => {
    const { container } = render(wrap(<TerminalSidebar activePage="dashboard" workspaceReady onNav={() => {}} narrowMode narrowOverlayOpen onOpenPalette={() => {}} onNewThread={() => {}} />));
    const bar = container.querySelector('.sidebar-view-bar') as HTMLElement;
    expect(within(bar).getByRole('button', { name: 'Search' })).toBeTruthy();
    expect(within(bar).getByRole('button', { name: 'New thread' })).toBeTruthy();
    expect(bar.hasAttribute('data-new-thread')).toBe(false);
  });
});

describe('TerminalSidebar BottomNav', () => {
  it.each([false, true])('switches between By workspace and Recent with the view tabs (narrow: %s)', (narrow) => {
    render(wrap(<TerminalSidebar activePage="dashboard" onNav={() => {}} narrowMode={narrow} narrowOverlayOpen={narrow} />));
    const tablist = screen.getByRole('tablist', { name: 'Sidebar view' });
    const byProject = within(tablist).getByRole('tab', { name: 'By workspace' });
    const recent = within(tablist).getByRole('tab', { name: 'Recent' });
    const panel = screen.getByRole('tabpanel');
    expect(byProject.getAttribute('aria-selected')).toBe('true');
    expect(recent.getAttribute('aria-selected')).toBe('false');
    expect(panel.getAttribute('aria-labelledby')).toBe(byProject.id);
    // One tab stop for the pair; the arrows move between them.
    expect(byProject.tabIndex).toBe(0);
    expect(recent.tabIndex).toBe(-1);

    fireEvent.click(recent, { detail: 1 });
    expect(tablist.hasAttribute('data-fade')).toBe(true);
    expect(recent.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(recent.id);
    // Recent is the Activity view.
    expect(document.querySelector('.activity-view')).not.toBeNull();

    fireEvent.keyDown(recent, { key: 'ArrowRight' });
    expect(tablist.hasAttribute('data-fade')).toBe(false);
    expect(byProject.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(byProject);
    expect(document.querySelector('.activity-view')).toBeNull();
  });

  it('shows a machine that went offline in the foot and opens Settings on Machines from it', () => {
    vi.useFakeTimers({ now: Date.parse('2026-11-10T10:00:00Z') });
    const opened = vi.fn();
    const onSection = (event: Event) => opened((event as CustomEvent<{ section?: string }>).detail?.section);
    window.addEventListener(OPEN_SETTINGS_SECTION_EVENT, onSection);
    try {
      render(wrap(<TerminalSidebar activePage="dashboard" onNav={() => {}} />));
      expect(screen.queryByRole('button', { name: /offline/ })).toBeNull();

      act(() => {
        reportRemoteRecoveryFailure(
          { id: 'cplus', name: 'build+', transport: 'ssh', sshHost: 'c-plus.example', hasToken: false, createdAt: 0, updatedAt: 0 },
          new Error('ssh: connect timed out'),
        );
      });
      // A blip inside the recovery grace period stays quiet, as the topbar's does.
      expect(screen.queryByRole('button', { name: /offline/ })).toBeNull();

      act(() => { vi.advanceTimersByTime(REMOTE_RECOVERY_GRACE_MS + 1); });
      const chip = screen.getByRole('button', { name: 'build+ offline, open Machines settings' });
      expect(chip.textContent).toBe('build+ offline');
      expect(chip.querySelector('.sidebar-conn-chip__dot')).not.toBeNull();
      fireEvent.click(chip);
      expect(opened).toHaveBeenCalledWith('machines');

      act(() => { clearRemoteRecoveryIssue('cplus'); });
      expect(screen.queryByRole('button', { name: /offline/ })).toBeNull();
    } finally {
      window.removeEventListener(OPEN_SETTINGS_SECTION_EVENT, onSection);
      clearRemoteRecoveryIssue('cplus');
      vi.useRealTimers();
    }
  });

  it('leaves the drawer and its scrim where a drag puts them, opening or closing', async () => {
    // The drag moves them through these motion values. A target dropped from
    // animate would slide back to initial instead (motion's removed-key fallback).
    const x = motionValue<number | string>('-100%');
    const scrim = motionValue(0);
    const settled = vi.fn();
    const ui = (open: boolean, active: boolean) => wrap(
      <TerminalSidebar activePage="dashboard" onNav={() => {}} narrowMode narrowOverlayOpen={open} onCloseOverlay={() => {}} onOverlaySettled={settled} overlayDrag={{ x, scrim, active }} />,
    );
    const frames = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    const { rerender } = render(ui(true, false));
    await waitFor(() => expect(settled).toHaveBeenLastCalledWith(true));
    rerender(ui(false, false));
    await waitFor(() => expect(settled).toHaveBeenLastCalledWith(false));
    await frames();

    // An edge swipe opens the parked drawer and moves it with the finger.
    x.set(-200);
    scrim.set(0.4);
    rerender(ui(true, true));
    await frames();
    expect(x.get()).toBe(-200);
    expect(scrim.get()).toBe(0.4);

    // Released open, then dragged to close.
    x.set(0);
    scrim.set(1);
    rerender(ui(true, false));
    await waitFor(() => expect(settled).toHaveBeenLastCalledWith(true));
    await frames();
    x.set(-50);
    scrim.set(0.8);
    rerender(ui(true, true));
    await frames();
    expect(x.get()).toBe(-50);
    expect(scrim.get()).toBe(0.8);
  });

  it('slides the narrow drawer out as a ghost that is no longer a layer, then parks it for the next open', async () => {
    const onClose = vi.fn();
    const onNav = vi.fn();
    const settled = vi.fn();
    const ui = (open: boolean) => wrap(
      <TerminalSidebar activePage="dashboard" onNav={onNav} narrowMode narrowOverlayOpen={open} onCloseOverlay={onClose} onOverlaySettled={settled} />,
    );
    const { container, rerender } = render(ui(false));
    expect(container.querySelector('aside')).toBeNull();

    rerender(ui(true));
    const aside = container.querySelector('aside') as HTMLElement;
    expect(aside.dataset.escapeLayer).toBe('shell');
    expect(aside.getAttribute('aria-hidden')).toBeNull();
    const scrim = aside.previousElementSibling as HTMLElement;
    fireEvent.mouseDown(scrim);
    expect(onClose).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(settled).toHaveBeenLastCalledWith(true));

    rerender(ui(false));
    // While it leaves: no Esc layer, out of the accessibility tree, no taps,
    // and its scrim no longer closes anything. Not inert: that would restyle
    // every row in the frame the slide starts.
    // (Exits resolve a frame later even with skipAnimations, setupTests.ts.)
    const ghost = container.querySelector('aside') as HTMLElement;
    expect(ghost).toBe(aside);
    expect(ghost.dataset.escapeLayer).toBeUndefined();
    expect(ghost.getAttribute('aria-hidden')).toBe('true');
    expect(ghost.hasAttribute('inert')).toBe(false);
    expect(document.querySelector('[data-escape-layer]')).toBeNull();
    fireEvent.mouseDown(ghost.previousElementSibling as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(within(ghost).getByText('Profile'));
    expect(onNav).not.toHaveBeenCalled();

    // Out: parked, not unmounted. Nothing renders, its contents keep their
    // layout, and the shell hears it is out.
    await waitFor(() => expect(ghost.dataset.parked).toBe('true'));
    expect(ghost.style.contentVisibility).toBe('hidden');
    expect((ghost.previousElementSibling as HTMLElement).style.visibility).toBe('hidden');
    expect(settled).toHaveBeenLastCalledWith(false);

    // The next open slides in the same drawer instead of building a new one.
    rerender(ui(true));
    expect(container.querySelector('aside')).toBe(aside);
    expect(aside.dataset.parked).toBeUndefined();
    expect(aside.style.contentVisibility).toBe('');
    expect(aside.dataset.escapeLayer).toBe('shell');
  });

  it('closes the narrow drawer at once when a destination inside it is chosen', async () => {
    // The shell closes the drawer from the same click (handleNavWithClose).
    function Shell() {
      const [open, setOpen] = React.useState(true);
      return (
        <>
          <button type="button" onClick={() => setOpen((value) => !value)}>Toggle drawer</button>
          <TerminalSidebar activePage="dashboard" onNav={() => setOpen(false)} narrowMode narrowOverlayOpen={open} onCloseOverlay={() => setOpen(false)} />
        </>
      );
    }
    const { container } = render(wrap(<Shell />));
    expect(container.querySelector('aside')).not.toBeNull();

    // Switching views is not a destination: the drawer stays.
    fireEvent.click(screen.getByRole('tab', { name: 'Recent' }));
    expect(container.querySelector('aside')?.getAttribute('aria-hidden')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'By workspace' }));

    // A tap on a destination: no ghost, so the page it opens is the only copy.
    const aside = container.querySelector('aside') as HTMLElement;
    fireEvent.click(screen.getByText('Profile'));
    expect(aside.dataset.parked).toBe('true');
    expect(aside.getAttribute('aria-hidden')).toBe('true');

    // Reopen, then choose with the keyboard.
    fireEvent.click(screen.getByRole('button', { name: 'Toggle drawer' }));
    expect(aside.dataset.parked).toBeUndefined();
    fireEvent.keyDown(within(aside).getByRole('button', { name: 'Profile' }), { key: 'Enter' });
    expect(aside.dataset.parked).toBe('true');

    // A dismissal from outside the drawer still slides it out.
    fireEvent.click(screen.getByRole('button', { name: 'Toggle drawer' }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    fireEvent.click(screen.getByRole('button', { name: 'Toggle drawer' }));
    expect(aside.getAttribute('aria-hidden')).toBe('true');
    expect(aside.dataset.parked).toBeUndefined();
    await waitFor(() => expect(aside.dataset.parked).toBe('true'));
    expect(container.querySelector('aside')).toBe(aside);
  });
});
