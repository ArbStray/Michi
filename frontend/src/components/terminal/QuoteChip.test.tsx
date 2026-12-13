import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, fireEvent, screen } from '@testing-library/react';
import { QuoteChip } from './QuoteChip';
import type { QuoteOrigin } from '../../state/quoteOrigins';
import { HOVER_TIP_DELAY_MS } from '../ui/Popover';
import { AssistantScopeContext } from './assistant/assistantScope';
import { ATTACHED_QUOTE_SOURCE } from '../../lib/quoteFormat';

/** jsdom lays nothing out, so a row only cuts text when we say it does. */
const measured: Array<'scrollWidth' | 'clientWidth'> = [];
function withClippedText(clipped: boolean) {
  for (const [prop, value] of [['scrollWidth', clipped ? 400 : 100], ['clientWidth', 100]] as const) {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get: () => value });
    measured.push(prop);
  }
}

afterEach(() => {
  for (const prop of measured.splice(0)) delete (HTMLElement.prototype as Partial<HTMLElement>)[prop];
});

describe('QuoteChip', () => {
  it('unfolds the passage, and the toggle reports it is open', () => {
    withClippedText(true);
    const { getByRole, getByTestId, container } = render(<QuoteChip text="hello" />);
    const toggle = getByRole('button', { name: 'Show full quote' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('.t-ctx')!.className).toContain('is-expanded');
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)?.contains(getByTestId('quote-preview'))).toBe(true);
  });

  it('offers no toggle when the whole passage already shows', () => {
    withClippedText(false);
    const { queryByRole } = render(<QuoteChip text="short" />);
    expect(queryByRole('button')).toBeNull();
  });

  it('shows attached context as the composer’s chips, and a selection sent with it as the reply', () => {
    const chips = (container: HTMLElement) => [...container.querySelectorAll('.assistant-attach')].map((chip) => chip.textContent);
    const label = (container: HTMLElement) => container.querySelector('.t-ctx-label')?.textContent ?? null;
    // A reply to a selection.
    expect(label(render(<QuoteChip text="the passage" />).container)).toBe('Replying to selection');
    // The ⌘J assistant's page line and chips alone: chips, not their wire lines.
    const page = 'On screen: Home\n- companion_item: Email from issues@example.org (cmi-1) — Scan history failing';
    const alone = render(<QuoteChip text={page} source={ATTACHED_QUOTE_SOURCE} />).container;
    expect(chips(alone)).toEqual(['Home', 'Today · Email from issues@example.org']);
    expect(alone.textContent).not.toContain('companion_item');
    expect(label(alone)).toBeNull();
    // The context and a selection together: the selection is what it replies to.
    const both = render(<QuoteChip text={`${page}\n\nthe passage`} source={ATTACHED_QUOTE_SOURCE} />).container;
    expect(chips(both)).toEqual(['Home', 'Today · Email from issues@example.org']);
    expect(label(both)).toBe('Replying to selection');
    expect(both.querySelector('[data-testid="quote-preview"]')!.textContent).toBe('the passage');
  });

  it('reads an assistant message’s context from the quote itself after a reload', () => {
    const { container } = render(
      <AssistantScopeContext.Provider value>
        <QuoteChip text="On screen: Home" />
      </AssistantScopeContext.Provider>,
    );
    expect(container.querySelector('.assistant-attach')!.textContent).toBe('Home');
    // Outside the assistant, a quote is a selection, whatever it says.
    const other = render(<QuoteChip text="On screen: Home" />);
    expect(other.container.querySelector('.t-ctx-label')!.textContent).toBe('Replying to selection');
  });
});

describe('QuoteChip: back to the passage', () => {
  const PARENT = 'Docked panel squashes panes';
  const origin: QuoteOrigin = {
    where: 'parent', nodeId: 'parent', messageId: 'r1', markKey: 'branch', title: PARENT,
    context: { before: 'With the default mode, ', after: ' when Today opens.', moreBefore: true, moreAfter: false },
  };
  const card = () => screen.queryByRole('group', { name: `Quoted from ${PARENT}` });

  it('goes to the passage from the row’s ↰, also when the row unfolds', () => {
    withClippedText(true);
    const onOpen = vi.fn();
    render(<QuoteChip text="each pane takes half" origin={origin} onOpenOrigin={onOpen} />);
    fireEvent.click(screen.getByRole('button', { name: `Go to the passage in ${PARENT}` }));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(origin);
    // The row still unfolds from its chevron.
    expect(screen.getByRole('button', { name: 'Show full quote' })).toBeTruthy();
  });

  it('hovering the row shows the passage among the words around it, and the card goes there', () => {
    vi.useFakeTimers();
    try {
      withClippedText(false);
      const onOpen = vi.fn();
      const { container } = render(<QuoteChip text="each pane takes half" origin={origin} onOpenOrigin={onOpen} />);
      fireEvent.mouseEnter(container.querySelector('.t-ctx')!);
      act(() => { vi.advanceTimersByTime(HOVER_TIP_DELAY_MS); });
      expect(card()?.textContent).toContain('…With the default mode, each pane takes half when Today opens.');
      expect(card()!.querySelector('.t-quote-origin-passage')!.textContent).toBe('each pane takes half');
      fireEvent.click(card()!.querySelector('button')!);
      expect(onOpen).toHaveBeenCalledExactlyOnceWith(origin);
      expect(card()).toBeNull();
    } finally {
      act(() => { vi.advanceTimersByTime(1_000); });
      vi.useRealTimers();
    }
  });

  it('keyboard focus on the ↰ opens the card at once', () => {
    withClippedText(false);
    render(<QuoteChip text="each pane takes half" origin={origin} onOpenOrigin={() => {}} />);
    fireEvent.keyDown(document, { key: 'Tab' });
    act(() => { screen.getByRole('button', { name: `Go to the passage in ${PARENT}` }).focus(); });
    expect(card()).not.toBeNull();
  });

  it('a long passage keeps its two ends in the card', () => {
    withClippedText(false);
    const long = `${'start '.repeat(30)}middle ${'end '.repeat(30)}`.trim();
    render(<QuoteChip text={long} origin={{ ...origin, context: undefined }} onOpenOrigin={() => {}} />);
    fireEvent.keyDown(document, { key: 'Tab' });
    act(() => { screen.getByRole('button', { name: `Go to the passage in ${PARENT}` }).focus(); });
    const ends = [...card()!.querySelectorAll('.t-quote-origin-passage')].map((el) => el.textContent!);
    expect(ends).toHaveLength(2);
    expect(ends[0].startsWith('start')).toBe(true);
    expect(ends[1].endsWith('end')).toBe(true);
    expect(card()!.textContent).not.toContain('middle');
    expect(card()!.querySelector('.t-quote-origin-gap')).not.toBeNull();
  });

  it('a quote of the reply above names it so', () => {
    withClippedText(false);
    render(<QuoteChip text="each pane" origin={{ where: 'above', nodeId: 'n1', messageId: 'r1', markKey: 'u1:quote' }} onOpenOrigin={() => {}} />);
    expect(screen.getByRole('button', { name: 'Go to the passage above' })).toBeTruthy();
  });

  it('a file’s quote has no way back to a reply', () => {
    withClippedText(false);
    render(<QuoteChip text="line" source={{ type: 'artifact', filePath: 'a.md' }} origin={origin} onOpenOrigin={() => {}} />);
    expect(screen.queryByRole('button', { name: /Go to the passage/ })).toBeNull();
  });
});
