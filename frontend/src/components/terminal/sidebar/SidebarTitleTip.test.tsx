import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SidebarTitleTip } from './SidebarTitleTip';

const LONG = 'A long title the row cuts';

function List({ menuOpen = false }: { menuOpen?: boolean }) {
  const ref = React.useRef<HTMLDivElement>(null);
  return (
    <>
      <div ref={ref} data-testid="sidebar">
        <div className="t-row-hover" data-testid="long" tabIndex={0}>
          <span className="sb-row-title">{LONG}</span>
          <span className={menuOpen ? 'row-kebab is-open' : 'row-kebab'}><button type="button">⋯</button></span>
        </div>
        <div className="t-row-hover" data-testid="other" tabIndex={0}><span className="sb-row-title">Another long title</span></div>
        <div className="t-row-hover" data-testid="short" tabIndex={0}><span className="sb-row-title">Short</span></div>
        <SidebarTitleTip sidebarRef={ref} />
      </div>
      <button type="button">outside</button>
    </>
  );
}

const tip = () => screen.queryByRole('tooltip')?.textContent ?? null;
const wait = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
const over = (id: string) => fireEvent.mouseOver(screen.getByTestId(id));
const leave = (to: Element | null = null) => fireEvent(screen.getByTestId('sidebar'), new MouseEvent('mouseleave', { relatedTarget: to }));

describe('SidebarTitleTip', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    fireEvent.pointerDown(document.body);
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.textContent === 'Short' ? 80 : 300;
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100);
  });
  afterEach(() => {
    vi.advanceTimersByTime(5_000); // past the warm window, so the next test dwells
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('shows a cut title after the dwell, the next row at once, and nothing for a title that fits', async () => {
    render(<List />);
    over('long');
    await wait(300);
    expect(tip()).toBeNull();
    await wait(300);
    expect(tip()).toBe(LONG);
    over('other');
    expect(tip()).toBe('Another long title');
    over('short');
    await wait(1_000);
    expect(tip()).toBeNull();
  });

  it('stays while the pointer is on the tip and closes once it has left both', async () => {
    render(<List />);
    over('long');
    await wait(600);
    leave(screen.getByRole('tooltip'));
    expect(tip()).toBe(LONG);
    leave(document.body);
    expect(tip()).toBeNull();
  });

  it('closes on a press and stays closed until the pointer leaves the row', async () => {
    render(<List />);
    over('long');
    await wait(600);
    fireEvent.pointerDown(screen.getByTestId('long'));
    expect(tip()).toBeNull();
    over('long');
    await wait(1_000);
    expect(tip()).toBeNull();
    leave();
    over('long');
    await wait(600);
    expect(tip()).toBe(LONG);
  });

  it('opens at once for keyboard focus, not for a click’s focus, and closes on Esc and blur', () => {
    render(<List />);
    const row = screen.getByTestId('long');
    fireEvent.focusIn(row);
    expect(tip()).toBeNull();
    fireEvent.keyDown(document, { key: 'Tab' });
    fireEvent.focusIn(row);
    expect(tip()).toBe(LONG);
    fireEvent.keyDown(row, { key: 'Escape' });
    expect(tip()).toBeNull();
    fireEvent.focusIn(row);
    expect(tip()).toBe(LONG);
    fireEvent.focusOut(row);
    expect(tip()).toBeNull();
  });

  it('leaves the row’s own buttons, an open menu and touch alone', async () => {
    const { rerender } = render(<List />);
    fireEvent.mouseOver(screen.getByText('⋯'));
    await wait(1_000);
    expect(tip()).toBeNull();
    rerender(<List menuOpen />);
    over('long');
    await wait(1_000);
    expect(tip()).toBeNull();
    rerender(<List />);
    // jsdom has no PointerEvent, so fireEvent would drop pointerType.
    fireEvent(document.body, Object.assign(new MouseEvent('pointerdown', { bubbles: true }), { pointerType: 'touch' }));
    over('other');
    await wait(1_000);
    expect(tip()).toBeNull();
  });
});
