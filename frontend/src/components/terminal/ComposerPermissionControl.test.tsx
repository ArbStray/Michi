import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ComposerPermissionControl } from './ComposerPermissionControl';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('ComposerPermissionControl runtime ownership', () => {
  it('explains the streaming lock while remaining focusable and refusing activation', async () => {
    const onChange = vi.fn();
    render(<ComposerPermissionControl mode="ask" runtimeIds={['claude']} onChange={onChange}
      disabled disabledReason="Available when the reply ends" />);
    const chip = screen.getByRole('button', { name: 'Permissions: Ask' });
    expect(chip.getAttribute('aria-disabled')).toBe('true');
    expect(chip.hasAttribute('disabled')).toBe(false);
    chip.focus();
    expect(document.activeElement).toBe(chip);
    fireEvent.click(chip);
    fireEvent.keyDown(chip, { key: 'ArrowDown' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.mouseEnter(chip);
    expect((await screen.findByRole('tooltip')).textContent).toBe('Available when the reply ends');
  });

  it.each([
    ['claude', 'Claude', false, true],
    ['codex', 'Codex', false, true],
    ['kiro', 'Kiro', true, false],
    ['pi', 'Pi', true, false],
    ['crew', 'Kiro Crew', false, false],
    ['antigravity', 'Antigravity', false, false],
  ])('keeps every mode on %s and separates YOLO from ordinary modes', async (runtime, label, approve, yolo) => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ approvals: true, mcpDeclared: true, mcpRouted: true }) })));
    const onChange = vi.fn();
    render(<ComposerPermissionControl mode="ask" runtimeIds={[runtime]} approveForMeRuntimeIds={approve ? [runtime] : []} onChange={onChange} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Permissions: Ask' }));
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((item) => item.querySelector('.michi-menu-label > span')?.textContent)).toEqual(['Ask', 'Approve for me', 'Trust', 'YOLO']);
    const approveItem = items[1];
    const yoloItem = items[3];
    expect(approveItem.getAttribute('aria-disabled') === 'true').toBe(!approve);
    expect(yoloItem.getAttribute('aria-disabled') === 'true').toBe(!yolo);
    if (!approve) {
      expect(approveItem.textContent).toContain(`Not on ${label}`);
      fireEvent.click(approveItem);
      expect(onChange).not.toHaveBeenCalled();
    }
    if (!yolo) expect(yoloItem.textContent).toContain(`Not on ${label}`);
    expect(yoloItem.getAttribute('data-danger')).toBe('true');
    expect(yoloItem.previousElementSibling?.classList.contains('michi-menu-divider')).toBe(true);
  });

  it('requires setup when the approval grant is missing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ approvals: false }) })));
    render(<ComposerPermissionControl mode="ask" runtimeIds={['crew']} onChange={vi.fn()} />);
    const status = await screen.findByText('Crew setup required');
    expect(status.title).toContain('sessionApproval');
    expect(screen.queryByText('Crew approvals')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Permissions: Ask' })).toBeNull();
  });

  it('offers Ask after required MCP and approvals are configured', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ approvals: true, mcpDeclared: true, mcpRouted: true }) })));
    render(<ComposerPermissionControl mode="ask" runtimeIds={['crew']} onChange={vi.fn()} />);
    expect(await screen.findByRole('button', { name: 'Permissions: Ask' })).toBeTruthy();
  });

  it('requires setup when the MCP route is missing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ approvals: true, mcpDeclared: true, mcpRouted: false }) })));
    render(<ComposerPermissionControl mode="ask" runtimeIds={['crew']} onChange={vi.fn()} />);
    expect((await screen.findByText('Crew setup required')).title).toContain('Stub / Routed');
    expect(screen.queryByRole('button', { name: 'Permissions: Ask' })).toBeNull();
  });

  it('shows Sync when installed App is older and refreshes after returning from Crew', async () => {
    const fetcher = vi.fn(async () => ({ ok: true, json: async () => ({ approvals: true, mcpDeclared: true, mcpRouted: true,
      updateRequired: true, installedVersion: '0.5.0', expectedVersion: '0.6.0' }) }));
    vi.stubGlobal('fetch', fetcher);
    render(<ComposerPermissionControl mode="ask" runtimeIds={['crew']} onChange={vi.fn()} />);
    expect((await screen.findByText('Sync Crew App')).title).toContain('0.6.0');
    fetcher.mockImplementation(async () => ({ ok: true, json: async () => ({ approvals: true, mcpDeclared: true, mcpRouted: true,
      updateRequired: false, installedVersion: '0.6.0', expectedVersion: '0.6.0' }) }));
    window.dispatchEvent(new Event('focus'));
    expect(await screen.findByRole('button', { name: 'Permissions: Ask' })).toBeTruthy();
  });

  it('offers Reconnect when Kiro Crew 0.13 needs the owner to enable the App again, then shows the selector', async () => {
    let reconnected = false;
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/crew/reconnect')) {
        expect(init?.method).toBe('POST');
        reconnected = true;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return { ok: true, json: async () => ({ approvals: true, mcpDeclared: true, mcpRouted: true, reconnectRequired: !reconnected }) };
    });
    vi.stubGlobal('fetch', fetcher);
    render(<ComposerPermissionControl mode="ask" runtimeIds={['crew']} onChange={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect Crew' }));
    expect(await screen.findByRole('button', { name: 'Permissions: Ask' })).toBeTruthy();
    expect(reconnected).toBe(true);
  });

  it('keeps Reconnect available with the reason when Kiro Crew refuses it', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/crew/reconnect')
      ? new Response(JSON.stringify({ error: 'Kiro Crew refused POST /api/apps/michi-crew-runtime/enable (HTTP 409)' }), { status: 502 })
      : { ok: true, json: async () => ({ approvals: true, mcpDeclared: true, mcpRouted: true, reconnectRequired: true }) }));
    render(<ComposerPermissionControl mode="ask" runtimeIds={['crew']} onChange={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect Crew' }));
    const failed = await screen.findByRole('button', { name: 'Reconnect failed' });
    expect(failed.title).toContain('HTTP 409');
  });

  it('distinguishes status loading from a backend failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    render(<ComposerPermissionControl mode="ask" runtimeIds={['crew']} onChange={vi.fn()} />);
    expect(screen.getByText('Checking Crew setup…')).toBeTruthy();
    expect((await screen.findByText('Crew setup unavailable')).title).toContain('backend connection');
  });

  it('warns on the choices that restart Claude while a workflow runs', async () => {
    const hint = 'Claude restarts on your next message, which stops the running workflow.';
    render(<ComposerPermissionControl mode="ask" runtimeIds={['claude']} onChange={vi.fn()} yoloRestartHint={hint} />);
    const chip = screen.getByRole('button', { name: 'Permissions: Ask' });
    expect(chip.title).toContain(hint);
    fireEvent.click(chip);
    expect((await screen.findByText(/lifts the runtime’s sandbox/)).textContent).toContain(hint);
    expect(screen.getByText(/keeps the runtime’s sandbox/).textContent).not.toContain(hint);
  });

  it('keeps the global selector for other registered runtimes alongside Crew', () => {
    render(<ComposerPermissionControl scope="global" mode="yolo" runtimeIds={['crew', 'codex']} onChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Permissions: YOLO' })).toBeTruthy();
  });
  it('offers Approve for me after Ask on Kiro V3 and saves the choice', async () => {
    const onChange = vi.fn();
    render(<ComposerPermissionControl mode="ask" runtimeIds={['kiro']} approveForMeRuntimeIds={['kiro']} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Permissions: Ask' }));
    const labels = (await screen.findAllByRole('menuitem')).map((item) => item.textContent ?? '');
    expect(labels.findIndex((text) => text.startsWith('Ask'))).toBeLessThan(labels.findIndex((text) => text.startsWith('Approve for me')));
    expect(labels.findIndex((text) => text.startsWith('Approve for me'))).toBeLessThan(labels.findIndex((text) => text.startsWith('Trust')));
    fireEvent.click(screen.getByText('Approve for me'));
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledWith('approve'));
  });

  it('keeps the chip focusable while a choice saves, refusing clicks until it settles', async () => {
    let finish = () => {};
    const onChange = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    render(<ComposerPermissionControl mode="ask" runtimeIds={['kiro']} onChange={onChange} />);
    const chip = screen.getByRole('button', { name: 'Permissions: Ask' });
    fireEvent.click(chip);
    fireEvent.click(await screen.findByText('Trust'));
    await vi.waitFor(() => expect(chip.getAttribute('aria-disabled')).toBe('true'));
    expect(chip.hasAttribute('disabled')).toBe(false);
    expect(chip.getAttribute('aria-busy')).toBe('true');
    expect(chip.textContent).toBe('Ask');
    await vi.waitFor(() => expect(chip.querySelector('.ui-busy-label > span:not([aria-hidden])')?.textContent).toBe('Saving…'));
    fireEvent.click(chip);
    expect(screen.queryByRole('menu')).toBeNull();
    await act(async () => { finish(); });
    expect(chip.hasAttribute('aria-disabled')).toBe(false);
  });

  it('shows Approve for me as the current choice, with the Ask shield', () => {
    render(<ComposerPermissionControl mode="approve" runtimeIds={['kiro']} approveForMeRuntimeIds={['kiro']} onChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Permissions: Approve for me' })).toBeTruthy();
  });

  it('shows Ask and explains why Approve for me is unavailable on an unsupported runtime', async () => {
    render(<ComposerPermissionControl mode="approve" runtimeIds={['claude']} approveForMeRuntimeIds={['kiro']} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Permissions: Ask' }));
    await screen.findAllByRole('menuitem');
    const item = screen.getByText('Approve for me').closest('[role="menuitem"]');
    expect(item?.getAttribute('aria-disabled')).toBe('true');
    expect(item?.textContent).toContain('Not on Claude');
  });

  it('offers Approve for me on Pi, and its copy no longer names only Kiro', async () => {
    render(<ComposerPermissionControl mode="ask" runtimeIds={['pi']} approveForMeRuntimeIds={['pi']} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Permissions: Ask' }));
    await screen.findAllByRole('menuitem');
    const copy = screen.getByText('Approve for me').closest('[role="menuitem"]')?.textContent ?? '';
    expect(copy).toContain('Edits inside the workspace run automatically; anything else asks.');
    expect(copy).not.toMatch(/^Approve for meKiro approves/);
  });

  it('notes in the global setting that other runtimes use Ask', async () => {
    render(<ComposerPermissionControl scope="global" mode="ask" runtimeIds={['kiro', 'codex']} approveForMeRuntimeIds={['kiro']} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Permissions: Ask' }));
    expect((await screen.findByText(/Edits inside the workspace run automatically/)).textContent).toContain('Other runtimes use Ask.');
  });
});

describe('ComposerPermissionControl marks', () => {
  afterEach(cleanup);
  // UX-IN-02: the four modes read apart icon-only, and YOLO in effect is in the danger hue.
  it('gives each mode its own mark, and marks YOLO on the chip', () => {
    const marks = (['ask', 'approve', 'trust', 'yolo'] as const).map((mode) => {
      const { unmount } = render(<ComposerPermissionControl mode={mode} runtimeIds={['claude']} approveForMeRuntimeIds={['claude']} onChange={vi.fn()} compact />);
      const chip = screen.getByRole('button', { name: /^Permissions:/ });
      const mark = { mode: chip.getAttribute('data-mode'), svg: chip.querySelector('svg')?.innerHTML ?? '' };
      unmount();
      return mark;
    });
    expect(marks.map((m) => m.mode)).toEqual(['ask', 'approve', 'trust', 'yolo']);
    expect(new Set(marks.map((m) => m.svg)).size).toBe(4);
  });
});

it('cross-fades the saved mode while exposing just its new name', () => {
  const props = { runtimeIds: ['claude'], onChange: vi.fn() };
  fireEvent.pointerDown(document.body);
  const { rerender } = render(<ComposerPermissionControl {...props} mode="ask" />);
  rerender(<ComposerPermissionControl {...props} mode="trust" />);
  const chip = screen.getByRole('button', { name: 'Permissions: Trust' });
  expect(chip.querySelector('[data-leaving]')?.textContent).toBe('Ask');
  expect(chip.querySelector('[aria-hidden="true"] > svg')).toBeTruthy();
});
