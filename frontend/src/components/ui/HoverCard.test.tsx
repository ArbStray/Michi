import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HoverCard } from './HoverCard';
import { HOVER_TIP_DELAY_MS } from './Popover';

function setup() {
  render(
    <>
      <HoverCard label="Details" card={() => <button type="button">Act</button>}>
        <a href="https://example.com/x">link</a>
      </HoverCard>
      <button type="button">elsewhere</button>
    </>,
  );
  return screen.getByRole('link', { name: 'link' });
}

const card = () => screen.queryByRole('group', { name: 'Details' });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  act(() => { vi.advanceTimersByTime(1_000); });
  vi.useRealTimers();
});

describe('HoverCard', () => {
  it('opens after the hover dwell, stays while the pointer moves onto it, and goes once it leaves both', () => {
    const link = setup();
    fireEvent.mouseEnter(link);
    act(() => { vi.advanceTimersByTime(HOVER_TIP_DELAY_MS - 1); });
    expect(card()).toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    const open = card()!;
    expect(open).not.toBeNull();
    expect(link.getAttribute('aria-describedby')).toBe(open.firstElementChild?.id);
    expect(open.getAttribute('data-escape-layer')).toBe('over');
    fireEvent.mouseLeave(link, { relatedTarget: open });
    expect(card()).not.toBeNull();
    fireEvent.mouseLeave(open, { relatedTarget: link });
    expect(card()).not.toBeNull();
    fireEvent.mouseLeave(open, { relatedTarget: document.body });
    expect(card()).toBeNull();
  });

  it('a press inside it keeps it; a press elsewhere, or Esc, closes it', () => {
    const link = setup();
    fireEvent.mouseEnter(link);
    act(() => { vi.advanceTimersByTime(HOVER_TIP_DELAY_MS); });
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Act' }));
    expect(card()).not.toBeNull();
    fireEvent.pointerDown(screen.getByRole('button', { name: 'elsewhere' }));
    expect(card()).toBeNull();
    // Within the warm window a hover opens the next card at once.
    fireEvent.mouseEnter(link);
    expect(card()).not.toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(card()).toBeNull();
  });

  it('an action in it that leaves can close it', () => {
    render(
      <HoverCard label="Details" card={(close) => <button type="button" onClick={close}>Go</button>}>
        <a href="https://example.com/x">link</a>
      </HoverCard>,
    );
    fireEvent.mouseEnter(screen.getByRole('link', { name: 'link' }));
    act(() => { vi.advanceTimersByTime(HOVER_TIP_DELAY_MS); });
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(card()).toBeNull();
  });

  it('keyboard focus opens it at once, and focus moving into it keeps it', () => {
    const link = setup();
    fireEvent.keyDown(document, { key: 'Tab' });
    act(() => { link.focus(); });
    expect(card()).not.toBeNull();
    const act1 = screen.getByRole('button', { name: 'Act' });
    act(() => { act1.focus(); });
    expect(card()).not.toBeNull();
    act(() => { screen.getByRole('button', { name: 'elsewhere' }).focus(); });
    expect(card()).toBeNull();
  });
});

it('anchors the bottom edge above the link and re-places the card when its size changes', () => {
  const link = setup();
  link.getBoundingClientRect = () => new DOMRect(100, 240, 90, 20);
  let height = 30;
  const offset = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => height);
  let resize!: () => void;
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: () => void) { resize = cb; }
    observe() {} disconnect() {}
  });
  try {
    fireEvent.mouseEnter(link);
    act(() => { vi.advanceTimersByTime(HOVER_TIP_DELAY_MS); });
    expect(card()!.style.top).toBe('266px');
    link.getBoundingClientRect = () => new DOMRect(100, window.innerHeight - 100, 90, 20);
    height = 160;
    act(() => resize());
    expect(card()!.style.bottom).toBe('106px');
    height = 200;
    act(() => resize());
    expect(card()!.style.bottom).toBe('106px');
    expect(card()!.style.top).toBe('');
  } finally { offset.mockRestore(); vi.unstubAllGlobals(); }
});
