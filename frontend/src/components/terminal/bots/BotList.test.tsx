import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BotList, botPreviewText, orderBots, type BotListProps } from './BotList';
import { botItem, BUILDER, MICHI, NOW, REVIEWER, SCOUT } from './botTestFixtures';

function list(patch: Partial<BotListProps> = {}) {
  const props: BotListProps = {
    bots: [SCOUT, BUILDER, MICHI, REVIEWER],
    currentBotId: 'builder',
    onSelect: vi.fn(),
    onSearch: vi.fn(),
    onNewBot: vi.fn(),
    now: NOW,
    ...patch,
  };
  return { props, ...render(<BotList {...props} />) };
}
const rows = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[data-bot-row]'));
const names = () => rows().map((row) => row.querySelector('.area-side__label')!.textContent);

describe('BotList', () => {
  it('lists Michi first, a rule, then the other Bots in their saved order', () => {
    const { container } = list();
    expect(names()).toEqual(['Michi', 'Builder', 'Reviewer', 'Scout']);
    const separator = screen.getByRole('separator');
    expect(rows()[0].compareDocumentPosition(separator) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(separator.compareDocumentPosition(rows()[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // D12: Bot mode has no Recent.
    expect(container.textContent).not.toMatch(/Recent/);
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('draws no rule when only Michi is there', () => {
    list({ bots: [MICHI] });
    expect(names()).toEqual(['Michi']);
    expect(screen.queryByRole('separator')).toBeNull();
  });

  it('orders Bots by position, then by when they were made', () => {
    const a = botItem({ id: 'a', position: 2, createdAt: 5 });
    const b = botItem({ id: 'b', position: 2, createdAt: 1 });
    const c = botItem({ id: 'c', position: 1 });
    expect(orderBots([a, MICHI, b, c]).others.map((bot) => bot.id)).toEqual(['c', 'b', 'a']);
    expect(orderBots([a, MICHI, b, c]).builtin.map((bot) => bot.id)).toEqual(['michi']);
  });

  it('shows each Bot’s latest reply on one line, and its role before it has one', () => {
    list({
      bots: [
        MICHI,
        botItem({ id: 'builder', preview: { kind: 'reply', text: 'Fixed the phone\nkeyboard.', at: NOW - 2 * 60_000, by: 'bot' } }),
        botItem({ id: 'reviewer', name: 'Reviewer', position: 2, preview: { kind: 'reply', text: 'look at cr-123', at: NOW - 3 * 3_600_000, by: 'user' } }),
      ],
    });
    const [michi, builder, reviewer] = rows();
    expect(michi.querySelector('.area-side__sub')!.textContent).toBe('Keeps the whole picture.');
    expect(builder.querySelector('.area-side__sub')!.textContent).toBe('Fixed the phone keyboard.');
    expect(reviewer.querySelector('.area-side__sub')!.textContent).toBe('You: look at cr-123');
    for (const row of [michi, builder, reviewer]) expect(row.querySelector('.area-side__sub')!.hasAttribute('data-tone')).toBe(false);
  });

  it('shows what waits on you in the waiting tone and a failure in the error tone', () => {
    list({
      bots: [
        MICHI,
        botItem({ id: 'builder', pendingCount: 1, preview: { kind: 'pending', text: 'npm test needs your OK · Fix phone keyboard', at: NOW - 60_000, by: 'bot' } }),
        botItem({ id: 'reviewer', name: 'Reviewer', position: 2, pendingCount: 1, preview: { kind: 'failed', text: 'Review CR · git fetch failed', at: NOW - 60_000, by: 'bot' } }),
      ],
    });
    const [, builder, reviewer] = rows();
    expect(builder.querySelector('.area-side__sub')!.textContent).toBe('npm test needs your OK · Fix phone keyboard');
    expect(builder.querySelector('.area-side__sub')!.getAttribute('data-tone')).toBe('waiting');
    expect(reviewer.querySelector('.area-side__sub')!.textContent).toBe('Review CR · git fetch failed');
    expect(reviewer.querySelector('.area-side__sub')!.getAttribute('data-tone')).toBe('failed');
  });

  it('times each row by the Bot’s last activity, with or without a preview', () => {
    list({
      bots: [
        botItem({ ...MICHI, lastActivityAt: NOW - 3 * 86_400_000 }),
        // A task changed after the last reply: the row's time is the task's.
        botItem({ id: 'builder', lastActivityAt: NOW - 2 * 60_000, preview: { kind: 'reply', text: 'On it.', at: NOW - 3 * 3_600_000, by: 'bot' } }),
      ],
    });
    const [michi, builder] = rows();
    expect(michi.querySelector('.bot-row__time')!.textContent).toBe('3d');
    expect(builder.querySelector('.bot-row__time')!.textContent).toBe('2m');
  });

  it('reads a preview as plain one-line text, adding "You:" only to the user’s own reply', () => {
    expect(botPreviewText({ preview: null, role: '  Reviews\n changes. ' })).toBe('Reviews changes.');
    expect(botPreviewText({ preview: { kind: 'reply', text: 'ok', at: 1, by: 'bot' }, role: 'r' })).toBe('ok');
    expect(botPreviewText({ preview: { kind: 'reply', text: 'ok', at: 1, by: 'user' }, role: 'r' })).toBe('You: ok');
    expect(botPreviewText({ preview: { kind: 'pending', text: 'Pick A or B · Draft', at: 1, by: 'bot' }, role: 'r' })).toBe('Pick A or B · Draft');
  });

  it('marks the Bot in view as the current row and opens a Bot on a click', () => {
    const { props } = list();
    expect(rows().map((row) => row.getAttribute('aria-current'))).toEqual([null, 'true', null, null]);
    fireEvent.click(rows()[2]);
    expect(props.onSelect).toHaveBeenCalledExactlyOnceWith('reviewer');
  });

  it('rows are buttons, so Enter and Space open them; ↑ ↓ Home End move between them', () => {
    list();
    const [michi, builder, reviewer, scout] = rows();
    for (const row of rows()) {
      expect(row.tagName).toBe('BUTTON');
      expect(row.type).toBe('button');
    }
    builder.focus();
    fireEvent.keyDown(builder, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(reviewer);
    fireEvent.keyDown(reviewer, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(scout);
    // The ends hold.
    fireEvent.keyDown(scout, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(scout);
    fireEvent.keyDown(scout, { key: 'Home' });
    expect(document.activeElement).toBe(michi);
    fireEvent.keyDown(michi, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(michi);
    fireEvent.keyDown(michi, { key: 'End' });
    expect(document.activeElement).toBe(scout);
    fireEvent.keyDown(scout, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(reviewer);
  });

  it('leaves a shortcut with ⌘ or Ctrl to the shell', () => {
    list();
    const [, builder] = rows();
    builder.focus();
    fireEvent.keyDown(builder, { key: 'ArrowDown', metaKey: true });
    expect(document.activeElement).toBe(builder);
  });

  it('shows what runs, what waits on you and an unread report on the avatar, and says them', () => {
    list({ bots: [MICHI, botItem({ running: true, pendingCount: 2, unread: true })] });
    const builder = rows()[1];
    expect(builder.querySelector('.bot-avatar__ring')).not.toBeNull();
    expect(builder.querySelector('.bot-avatar__count')!.textContent).toBe('2');
    expect(builder.querySelector('.bot-avatar__unread')).not.toBeNull();
    expect(within(builder).getByText('running, 2 need you, new report')).toBeTruthy();
    expect(rows()[0].querySelector('.sr-only')).toBeNull();
  });

  it('has Search and New Bot in its header', () => {
    const { props } = list();
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(props.onSearch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'New Bot' }));
    expect(props.onNewBot).toHaveBeenCalledTimes(1);
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('shows a skeleton while the first load runs', () => {
    list({ bots: [], status: 'loading' });
    expect(screen.getByRole('status', { name: 'Loading Bots…' })).toBeTruthy();
    expect(rows()).toEqual([]);
    expect(screen.queryByText('No Bots yet.')).toBeNull();
  });

  it('says a load failed, with Retry, and keeps the Bots it had', () => {
    const onRetry = vi.fn();
    list({ status: 'error', onRetry });
    expect(screen.getByText('Couldn’t load Bots.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(names()).toEqual(['Michi', 'Builder', 'Reviewer', 'Scout']);
  });

  it('says so when there is no Bot', () => {
    list({ bots: [] });
    expect(screen.getByText('No Bots yet.')).toBeTruthy();
  });
});
