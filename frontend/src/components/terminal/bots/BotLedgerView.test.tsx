import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BotLedgerView, type BotLedgerViewProps } from './BotLedgerView';
import { BUILDER, ledgerLine, NOW } from './botTestFixtures';

const LINES = [
  ledgerLine(11, { kind: 'opened', text: 'Fix phone keyboard · opened' }),
  ledgerLine(14, { kind: 'needs_you', text: 'npm test needs your approval' }),
  ledgerLine(12, { kind: 'user_said', text: 'Only change the phone' }),
  ledgerLine(13, { kind: 'handed_out', text: 'Handed cr-123 to Reviewer', nodeId: null, task: { workspaceId: 'ws-remote', databaseId: 'db', rowId: 'r1' } }),
];

function view(patch: Partial<BotLedgerViewProps> = {}) {
  const props: BotLedgerViewProps = {
    bot: BUILDER, lines: LINES, cursorSeq: 12, nextBefore: null, onOpenSource: vi.fn(), onLoadOlder: vi.fn(), now: NOW, ...patch,
  };
  return { props, ...render(<BotLedgerView {...props} />) };
}
/** The list top to bottom: each line's id, and `cursor` where the read mark sits. */
const order = () => Array.from(document.querySelectorAll('.bot-ledger__lines > li'))
  .map((item) => (item.hasAttribute('data-ledger-cursor') ? 'cursor' : item.getAttribute('data-ledger-line')));

describe('BotLedgerView', () => {
  it('has one title line and no help paragraph', () => {
    const { container } = view();
    expect(screen.getByRole('heading', { name: 'Builder’s ledger' })).toBeTruthy();
    expect(container.querySelector('p')).toBeNull();
  });

  it('lists lines newest first, with the mark above the newest line the Bot has read', () => {
    view();
    expect(order()).toEqual(['L14', 'L13', 'cursor', 'L12', 'L11']);
    expect(screen.getByText('Builder read up to here')).toBeTruthy();
  });

  it('puts the mark on top once everything is read, and leaves it out when nothing on the page is', () => {
    const { rerender, props } = view({ cursorSeq: 20 });
    expect(order()).toEqual(['cursor', 'L14', 'L13', 'L12', 'L11']);
    rerender(<BotLedgerView {...props} cursorSeq={0} />);
    expect(order()).toEqual(['L14', 'L13', 'L12', 'L11']);
    rerender(<BotLedgerView {...props} cursorSeq={10} />);
    expect(order()).toEqual(['L14', 'L13', 'L12', 'L11']);
  });

  it('shows each line’s glyph, text and time, with English for the user’s own', () => {
    view();
    const line = (id: string) => document.querySelector(`[data-ledger-line="${id}"]`)!;
    expect(line('L14').querySelector('.bot-ledger__glyph')!.textContent).toBe('●');
    expect(line('L14').querySelector('.bot-ledger__glyph')!.getAttribute('data-tone')).toBe('waiting');
    expect(line('L14').querySelector('.bot-ledger__text')!.textContent).toBe('npm test needs your approval');
    expect(line('L14').querySelector('.bot-ledger__time')!.textContent).toBe('1h');
    expect(line('L13').querySelector('.bot-ledger__glyph')!.textContent).toBe('→');
    expect(line('L12').querySelector('.bot-ledger__glyph')!.textContent).toBe('You');
    expect(line('L11').querySelector('.bot-ledger__glyph')!.textContent).toBe('+');
  });

  it('opens a line’s source on a click, by its conversation or its task', () => {
    const { props } = view();
    fireEvent.click(screen.getByRole('button', { name: /npm test needs your approval/ }));
    expect(props.onOpenSource).toHaveBeenLastCalledWith(LINES[1]);
    fireEvent.click(screen.getByRole('button', { name: /Handed cr-123 to Reviewer/ }));
    expect(props.onOpenSource).toHaveBeenLastCalledWith(LINES[3]);
    expect(props.onOpenSource).toHaveBeenCalledTimes(2);
  });

  it('does not offer a line with no source as a button', () => {
    view({ lines: [ledgerLine(15, { text: 'Imported', nodeId: null, task: null })], cursorSeq: 0 });
    expect(screen.getByText('Imported')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Imported/ })).toBeNull();
  });

  it('loads older lines from where the page ends, and offers none at the start', () => {
    const { props, rerender } = view({ nextBefore: 11 });
    fireEvent.click(screen.getByRole('button', { name: 'Load older' }));
    expect(props.onLoadOlder).toHaveBeenCalledExactlyOnceWith(11);
    rerender(<BotLedgerView {...props} nextBefore={11} loadingOlder />);
    const busy = screen.getByRole('button', { name: /Load older|Loading…/ });
    expect(busy.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(busy);
    expect(props.onLoadOlder).toHaveBeenCalledTimes(1);
    rerender(<BotLedgerView {...props} nextBefore={null} />);
    expect(screen.queryByRole('button', { name: 'Load older' })).toBeNull();
  });

  it('says an empty ledger is empty, with its title', () => {
    view({ lines: [], cursorSeq: 0 });
    expect(screen.getByText('Nothing yet.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Builder’s ledger' })).toBeTruthy();
    expect(screen.queryByText('Builder read up to here')).toBeNull();
  });

  it('shows a skeleton while the first page loads', () => {
    view({ lines: [], status: 'loading' });
    expect(screen.getByRole('status', { name: 'Loading ledger…' })).toBeTruthy();
    expect(screen.queryByText('Nothing yet.')).toBeNull();
  });

  it('says a load failed, with Retry, and keeps the lines it had', () => {
    const onRetry = vi.fn();
    view({ status: 'error', onRetry });
    expect(screen.getByText('Couldn’t load the ledger.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(order()).toContain('L14');
  });

  it('offers Back only where the view replaced another', () => {
    const onBack = vi.fn();
    const { props, rerender } = view();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    rerender(<BotLedgerView {...props} onBack={onBack} />);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
