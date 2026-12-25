import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import TerminalTopbar from './Topbar';
import { ChatProvider } from '../../state/chatStore';
import { PrefsProvider } from '../../state/prefs';

// Avoid hitting the version endpoint in tests but keep the rest of the API
// surface (chatStore needs listAgentModes/etc.).
vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return {
    ...actual,
    checkVersion: vi.fn().mockResolvedValue({ updateAvailable: false }),
    triggerUpdate: vi.fn(),
    listAgentModes: vi.fn().mockResolvedValue({ availableModes: [], defaultModeId: null }),
  };
});

// Hide the Electron bridge.
vi.mock('../../lib/electronBridge', () => ({
  getElectron: () => null,
}));

function Wrap({ children }: { children: React.ReactNode }) {
  return (
    <PrefsProvider>
      <ChatProvider>{children}</ChatProvider>
    </PrefsProvider>
  );
}

beforeEach(() => {
  if (typeof window !== 'undefined') window.localStorage.clear();
});

describe('TerminalTopbar', () => {
  const baseProps = {
    page: 'dashboard' as const,
    onNav: () => {},
    sidebarCollapsed: false,
    onToggleSidebar: () => {},
    navigation: { canBack: false, canForward: false, onBack: () => {}, onForward: () => {} },
  };

  // getElectron is mocked to null above, so showBrowserBrand is true and the
  // Michi brand renders as a clickable home affordance.
  it('navigates home when the browser-mode brand is clicked', () => {
    const onNav = vi.fn();
    render(
      <Wrap>
        <TerminalTopbar {...baseProps} onNav={onNav} />
      </Wrap>,
    );
    fireEvent.click(screen.getByLabelText('Go home'));
    expect(onNav).toHaveBeenCalledWith('home');
  });

  // Owner 2026-12-23, "no tile, smaller name": the bare mark, then Michi at 15px/600.
  it.each([false, true])('draws the brand as the bare Michi mark and a 15px/600 name (sidebar collapsed: %s)', (sidebarCollapsed) => {
    const onNav = vi.fn();
    render(<Wrap><TerminalTopbar {...baseProps} sidebarCollapsed={sidebarCollapsed} onNav={onNav} /></Wrap>);
    const brand = screen.getByRole('button', { name: 'Go home' });
    expect(brand.querySelector('img')).toBeNull();
    const mark = brand.querySelector('svg[data-companion-glyph]');
    expect(mark?.getAttribute('width')).toBe('26');
    expect(brand.textContent).toBe('Michi');
    // Its own step of the scale (index.css --fs-brand: 15px), as the Home greeting has one.
    expect(brand.style.fontSize).toBe('var(--fs-brand)');
    expect(brand.style.fontWeight).toBe('600');
    expect(brand.style.letterSpacing).toBe('0');
    fireEvent.click(brand);
    expect(onNav).toHaveBeenCalledWith('home');
  });

  // Electron 45 inherits app-region and applies the boxes in tree order; with
  // the sidebar closed Zone 2 lies under Zone 1, so a no-drag box must come last.
  it('ends with a no-drag box over Zone 1 while the sidebar is closed', () => {
    const { container } = render(
      <Wrap>
        <TerminalTopbar {...baseProps} sidebarCollapsed sidebarRail />
      </Wrap>,
    );
    const bar = container.querySelector('.terminal-topbar')!;
    const last = bar.lastElementChild as HTMLElement;
    // jsdom drops -webkit-app-region; the attribute names the box that sets it.
    expect(last.hasAttribute('data-zone1-no-drag')).toBe(true);
    // Over the run of buttons only (the browser's brand at 10px through Search),
    // so the pads around them still drag the window.
    expect(last.style.left).toBe('10px');
    expect(last.style.width).toBe('230px');
  });

  it('keeps New thread in the top bar only while the conversation list is off screen, and Zone 1 counts it', () => {
    const props = { ...baseProps, onNewThread: vi.fn(), onOpenPalette: vi.fn() };
    const { container, rerender } = render(<Wrap><TerminalTopbar {...props} /></Wrap>);
    const newThread = () => screen.queryByRole('button', { name: 'New thread' });
    // The browser's brand at 10px, then toggle, back, forward and Search; the 8px pad ends Zone 1.
    const zone1 = () => (container.querySelector('.terminal-topbar-controls') as HTMLElement).style.width;
    const noDrag = () => (container.querySelector('[data-zone1-no-drag]') as HTMLElement).style.width;
    // Sidebar open on the conversation list: the + is the view tabs row's.
    expect(newThread()).toBeNull();
    expect(zone1()).toBe('218px');
    expect(noDrag()).toBe('200px');
    expect(screen.getByRole('button', { name: 'Search' })).toBeTruthy();

    rerender(<Wrap><TerminalTopbar {...props} sidebarCollapsed sidebarRail /></Wrap>);
    expect(newThread()?.classList.contains('topbar-new-chat')).toBe(true);
    expect(zone1()).toBe('248px');
    expect(noDrag()).toBe('230px');

    for (const page of ['spaces', 'scheduled', 'bots'] as const) {
      rerender(<Wrap><TerminalTopbar {...props} page={page} /></Wrap>);
      expect(newThread(), page).not.toBeNull();
      expect(zone1(), page).toBe('248px');
    }

    rerender(<Wrap><TerminalTopbar {...props} workspaceReady={false} /></Wrap>);
    expect(newThread()).not.toBeNull();

    rerender(<Wrap><TerminalTopbar {...props} /></Wrap>);
    expect(newThread()).toBeNull();
  });

  it('keeps a phone\'s + where it was, whatever its drawer does', () => {
    vi.stubGlobal('innerWidth', 390);
    try {
      const props = { ...baseProps, page: 'workspaces' as const, onNewThread: vi.fn(), onOpenPalette: vi.fn() };
      const { rerender } = render(<Wrap><TerminalTopbar {...props} sidebarCollapsed={false} /></Wrap>);
      expect(screen.getByRole('button', { name: 'New thread' })).toBeTruthy();
      rerender(<Wrap><TerminalTopbar {...props} page="dashboard" sidebarCollapsed /></Wrap>);
      expect(screen.queryByRole('button', { name: 'New thread' })).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('leaves the phone controls uncovered', () => {
    vi.stubGlobal('innerWidth', 390);
    try {
      const { container } = render(<Wrap><TerminalTopbar {...baseProps} sidebarCollapsed /></Wrap>);
      expect(container.querySelector('[data-zone1-no-drag]')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('names its Artifacts toggle Pages where the backend keeps Artifacts as pages; both open what the shell picks', () => {
    const toggles = vi.fn();
    window.addEventListener('michi:toggle-artifacts', toggles);
    try {
      const { rerender } = render(<Wrap><TerminalTopbar {...baseProps} workspaceReady /></Wrap>);
      expect(screen.queryByRole('button', { name: 'Pages' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Artifacts' }));
      rerender(<Wrap><TerminalTopbar {...baseProps} workspaceReady artifactsAsPages /></Wrap>);
      expect(screen.queryByRole('button', { name: 'Artifacts' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Pages' }));
      expect(toggles).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener('michi:toggle-artifacts', toggles);
    }
  });
});
