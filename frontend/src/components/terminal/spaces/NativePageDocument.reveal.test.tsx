import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageDto } from 'michi-shared';
import NativePageDocument from './NativePageDocument';

// Blocks someone else writes into, rewrites in or removes from an open page, as
// the page's document shows them: fresh ones rise in, 40ms apart; rewritten
// ones light once; removed ones stay, inert, while they collapse; the person's
// own save lands in one frame.

const page = (by: PageDto['updatedBy'], ...ids: string[]): PageDto => ({
  id: 'pg-1', workspaceId: 'ws-1', parentId: null, position: 0, title: 'Notes', color: null, updatedAt: 1, updatedBy: by,
  pendingProposals: 0, helperNodeId: null, revision: ids.length, viewVersion: 1,
  blocks: ids.map((id) => ({ id, rev: 1, type: 'markdown', text: `Block ${id}` })),
});

const Doc = ({ page: current }: { page: PageDto }) => <NativePageDocument page={current} onEdit={vi.fn(async () => 'ok' as const)} onOpenPage={vi.fn()} renderDatabaseRef={() => null} />;
const frame = (container: HTMLElement, id: string) => container.querySelector<HTMLElement>(`.michi-doc-blocks > [data-block-id="${id}"]`);

describe('a page someone else writes into while it is open', () => {
  // Every animation of a test ends when the test says so.
  const finished = { resolve: () => {}, promise: Promise.resolve() };
  const animate = vi.fn(() => ({ finished: finished.promise, cancel: vi.fn() }) as unknown as Animation);
  beforeEach(() => {
    animate.mockClear();
    finished.promise = new Promise<void>((resolve) => { finished.resolve = resolve; });
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(0);
  });
  afterEach(() => {
    cleanup();
    delete (HTMLElement.prototype as { animate?: unknown }).animate;
    vi.useRealTimers();
  });

  it('raises the blocks the agent adds, in order, and leaves the person’s own settled', () => {
    const { rerender } = render(<Doc page={page('agent', 'a')} />);
    expect(animate).not.toHaveBeenCalled();
    vi.setSystemTime(5000);
    act(() => { rerender(<Doc page={page('agent', 'a', 'b', 'c')} />); });
    expect(animate.mock.contexts.map((el) => (el as HTMLElement).dataset.blockId)).toEqual(['b', 'c']);
    expect(animate.mock.calls.map((call) => (call as unknown as [unknown, { delay: number }])[1].delay)).toEqual([0, 40]);
    animate.mockClear();
    vi.setSystemTime(9000);
    act(() => { rerender(<Doc page={page('user', 'a', 'b', 'c', 'mine')} />); });
    expect(animate).not.toHaveBeenCalled();
  });

  it('keeps a block the agent removed, inert, until its collapse ends; the person’s own delete goes at once', async () => {
    const { container, rerender } = render(<Doc page={page('agent', 'a', 'b', 'c')} />);
    vi.setSystemTime(5000);
    act(() => { rerender(<Doc page={page('agent', 'a', 'c')} />); });
    const leaving = frame(container, 'b');
    expect(leaving).not.toBeNull();
    expect(leaving?.hasAttribute('data-leaving')).toBe(true);
    expect(leaving?.hasAttribute('inert')).toBe(true);
    expect(leaving?.getAttribute('aria-hidden')).toBe('true');
    expect(leaving?.style.overflow).toBe('hidden');
    // Still where it stood.
    expect([...container.querySelectorAll<HTMLElement>('.michi-doc-blocks > [data-block-id]')].map((el) => el.dataset.blockId)).toEqual(['a', 'b', 'c']);
    // The frame's height and margins close over 160ms on EASE.drawer while it fades over 100ms.
    expect(animate.mock.calls.map((call) => (call as unknown as [unknown, { duration: number }])[1].duration)).toEqual([160, 100]);
    await act(async () => { finished.resolve(); await Promise.resolve(); });
    expect(frame(container, 'b')).toBeNull();

    animate.mockClear();
    vi.setSystemTime(9000);
    act(() => { rerender(<Doc page={page('user', 'a')} />); });
    expect(frame(container, 'c')).toBeNull();
    expect(animate).not.toHaveBeenCalled();
  });

  it('keeps check-in pictures and players held throughout removal', () => {
    const sources = [{ nodeId: 'n-cmph-r1', turnId: 'cmp-r1', assistantId: 'self-n-cmph-r1-cmp-r1' }];
    const current = page('agent', 'a');
    current.blocks.push(
      { id: 'picture', rev: 1, type: 'markdown', text: '![Chart](https://example.com/chart.png)', sources },
      { id: 'player', rev: 1, type: 'video', url: 'https://example.com/movie.mp4', sources },
    );
    const { container, rerender } = render(<Doc page={current} />);
    const held = [...container.querySelectorAll('[data-checkin-media="held"]')];
    expect(held).toHaveLength(2);
    vi.setSystemTime(5000);
    rerender(<Doc page={page('agent', 'a')} />);
    expect(container.querySelector('img[src], video[src], source[src]')).toBeNull();
    for (const placeholder of held) expect(placeholder.closest('[data-leaving][inert]')).not.toBeNull();
  });

  it('collapses the last committed rewrite of a block', () => {
    const { container, rerender } = render(<Doc page={page('agent', 'a', 'b')} />);
    vi.setSystemTime(5000);
    const updated = page('agent', 'a', 'b');
    updated.blocks[1] = { id: 'b', rev: 2, type: 'markdown', text: 'Approved' };
    rerender(<Doc page={updated} />);
    expect(frame(container, 'b')?.textContent).toContain('Approved');
    rerender(<Doc page={page('agent', 'a')} />);
    expect(frame(container, 'b')?.textContent).toContain('Approved');
  });

  it('marks a block the agent rewrote in place for --t-slow, and not the person’s own edit', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(0);
    const { container, rerender } = render(<Doc page={page('agent', 'a', 'b')} />);
    vi.setSystemTime(5000);
    const rewritten = (by: PageDto['updatedBy'], rev: number, text: string): PageDto => {
      const next = page(by, 'a', 'b');
      next.blocks[1] = { id: 'b', rev, type: 'markdown', text };
      return next;
    };
    act(() => { rerender(<Doc page={rewritten('agent', 2, 'Block b, rewritten')} />); });
    expect(frame(container, 'b')?.hasAttribute('data-rewrite-flash')).toBe(true);
    expect(frame(container, 'a')?.hasAttribute('data-rewrite-flash')).toBe(false);
    act(() => { vi.advanceTimersByTime(600); });
    expect(frame(container, 'b')?.hasAttribute('data-rewrite-flash')).toBe(false);
    // The same words drawn again: nothing.
    act(() => { rerender(<Doc page={rewritten('agent', 2, 'Block b, rewritten')} />); });
    expect(frame(container, 'b')?.hasAttribute('data-rewrite-flash')).toBe(false);
    // The person's own edit (the saved page says so).
    vi.setSystemTime(9000);
    act(() => { rerender(<Doc page={rewritten('user', 3, 'Block b, mine')} />); });
    expect(frame(container, 'b')?.hasAttribute('data-rewrite-flash')).toBe(false);
  });

  it('draws a page it opens with settled, and what arrives while it settles', () => {
    const { container, rerender } = render(<Doc page={page('agent', 'a')} />);
    vi.setSystemTime(500);
    act(() => { rerender(<Doc page={page('agent', 'a', 'b')} />); });
    act(() => { rerender(<Doc page={page('agent', 'b')} />); });
    expect(animate).not.toHaveBeenCalled();
    expect(frame(container, 'a')).toBeNull();
  });
});
