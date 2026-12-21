import { formatChord } from '../../../lib/chord';
import { DEFAULT_KEYMAP } from '../../../state/keymap';
import { describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { BotTaskDto } from 'michi-shared';
import { BotTasksPanel } from './BotTasksPanel';
import { BotTaskRow } from './BotTaskRow';
import { BotTaskReceipt } from './BotTaskReceipt';
import type { BotFaceLookup } from './botTaskParts';
import { DAY, FIXTURE_NOW, MIN, fixtureStep, fixtureTask } from './botTaskFixtures';

const NAMES: Record<string, string> = { builder: 'Builder', reviewer: 'Reviewer' };
const botFace: BotFaceLookup = (id) => (NAMES[id] ? { name: NAMES[id], avatar: <span data-testid={`avatar-${id}`} /> } : null);
const HOST = { id: 'builder', name: 'Builder', avatar: <span data-testid="host-avatar" /> };

function panel(tasks: BotTaskDto[], outgoing: BotTaskDto[] = [], extra: Partial<ComponentProps<typeof BotTasksPanel>> = {}) {
  const calls = { open: vi.fn(), pages: vi.fn(), conv: vi.fn(), settings: vi.fn(), close: vi.fn(), older: vi.fn() };
  const view = render(
    <BotTasksPanel bot={HOST} tasks={tasks} outgoing={outgoing} now={FIXTURE_NOW} botFace={botFace}
      onOpenTask={calls.open} onOpenPages={calls.pages} onNewConversation={calls.conv} onSettings={calls.settings}
      onClose={calls.close} onSearchOlder={calls.older} {...extra} />,
  );
  return { ...view, calls };
}

const rowsIn = (name: string) => within(screen.getByRole('region', { name })).getAllByRole('button').filter((b) => b.classList.contains('bot-task-row'));
const titlesIn = (name: string) => rowsIn(name).map((row) => row.querySelector('.bot-task-row__name')?.textContent);

describe('BotTasksPanel', () => {
  it('groups Needs you oldest first with failed, Running, To do and a folded Done', () => {
    panel([
      fixtureTask('Fix phone keyboard', { state: 'waiting_user', request: { id: 'q2', kind: 'approval', short: 'npm test 要你批准', since: FIXTURE_NOW - 3 * MIN } }),
      fixtureTask('Migrate 0132', { state: 'waiting_user', request: { id: 'q1', kind: 'choice', short: '要你选方案 A / B', since: FIXTURE_NOW - 40 * MIN } }),
      fixtureTask('Export PDF', { state: 'failed', error: 'Export crashed', endedAt: FIXTURE_NOW - 10 * MIN }),
      fixtureTask('Autosave', { steps: [fixtureStep({ text: '改 CommentComposer', status: 'running' })] }),
      fixtureTask('Paused', { state: 'stopped', endedAt: FIXTURE_NOW - MIN }),
      fixtureTask('Shipped', { state: 'done', result: 'Merged', endedAt: FIXTURE_NOW - DAY }),
    ]);
    expect(screen.getByRole('heading', { name: 'Tasks' })).toBeTruthy();
    expect(titlesIn('Needs you 3')).toEqual(['Migrate 0132', 'Export PDF', 'Fix phone keyboard']);
    expect(titlesIn('Running 1')).toEqual(['Autosave']);
    expect(titlesIn('To do 1')).toEqual(['Paused']);
    const done = screen.getByRole('region', { name: 'Done' });
    const toggle = within(done).getByRole('button', { name: /Done/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Shipped')).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByText('Shipped')).toBeTruthy();
  });

  it('shows no To do group when it is empty, and one line when nothing is there', () => {
    const { unmount } = panel([fixtureTask('A')]);
    expect(screen.queryByRole('heading', { name: /To do/ })).toBeNull();
    unmount();
    panel([]);
    expect(screen.getByText('No tasks yet')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Done' })).toBeNull();
  });

  it('pages Done 5, then 10 more, and counts older ones toward ⌘K', () => {
    const done = Array.from({ length: 17 }, (_, i) => fixtureTask(`Done ${i + 1}`, { state: 'done', endedAt: FIXTURE_NOW - (i + 1) * MIN }));
    const older = [1, 2, 3].map((i) => fixtureTask(`Old ${i}`, { state: 'done', endedAt: FIXTURE_NOW - 8 * DAY }));
    const { calls } = panel([...done, ...older]);
    fireEvent.click(screen.getByRole('button', { name: /Done/ }));
    expect(titlesIn('Done')).toEqual(['Done 1', 'Done 2', 'Done 3', 'Done 4', 'Done 5']);
    fireEvent.click(screen.getByRole('button', { name: 'Show 10 more' }));
    expect(rowsIn('Done')).toHaveLength(15);
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }));
    expect(rowsIn('Done')).toHaveLength(17);
    expect(screen.queryByRole('button', { name: /^Show/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: `3 older · ${formatChord(DEFAULT_KEYMAP.chordOf('palette.toggle')!)}` }));
    expect(calls.older).toHaveBeenCalledOnce();
  });

  it('lists an outgoing handoff under its group with the other Bot’s avatar, and only once', () => {
    const handed = fixtureTask('Review keyboard fix', { botId: 'reviewer', steps: [fixtureStep({ text: '读 diff', status: 'running' })] });
    panel([fixtureTask('Mine')], [handed, handed]);
    const rows = rowsIn('Running 2');
    const row = rows.find((r) => r.textContent?.includes('Review keyboard fix'))!;
    expect(within(row).getByTestId('avatar-reviewer')).toBeTruthy();
    expect(row.querySelector('.bot-task-row__sub')?.textContent).toBe("Reviewer's");
    expect(within(rows.find((r) => r.textContent?.includes('Mine'))!).queryByTestId('avatar-builder')).toBeNull();
  });

  it('names whose an outgoing task is, also when its request takes the second line', () => {
    const asked = fixtureTask('Review phone keyboard', {
      botId: 'reviewer', state: 'waiting_user', request: { id: 'q', kind: 'choice', short: 'Review scope?', since: FIXTURE_NOW - 33 * MIN },
    });
    const running = fixtureTask('Review keyboard fix', { botId: 'reviewer', steps: [fixtureStep({ text: '读 diff', status: 'running' })] });
    panel([fixtureTask('Mine')], [asked, running]);
    // Builder's own task says no owner; the handed-out ones say Reviewer's, once.
    expect(screen.getByRole('button', { name: /^Mine/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: "Reviewer's Review phone keyboard 33m Review scope? needs you" })).toBeTruthy();
    expect(screen.getByRole('button', { name: "Reviewer's Review keyboard fix 读 diff running" })).toBeTruthy();
  });

  it('calls back for the header buttons and for a row', () => {
    const t = fixtureTask('A');
    const { calls } = panel([t]);
    fireEvent.click(screen.getByRole('button', { name: 'Open in Pages' }));
    fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Bot settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(rowsIn('Running 1')[0]);
    expect([calls.pages, calls.conv, calls.settings, calls.close].map((f) => f.mock.calls.length)).toEqual([1, 1, 1, 1]);
    expect(calls.open).toHaveBeenCalledWith(t.ref);
  });
});

describe('BotTaskRow', () => {
  const row = (task: BotTaskDto) => render(<BotTaskRow task={task} hostBotId="builder" botFace={botFace} now={FIXTURE_NOW} onOpen={() => {}} />).container.querySelector('.bot-task-row') as HTMLElement;
  const part = (el: HTMLElement, name: string) => el.querySelector(`.bot-task-row__${name}`)?.textContent ?? null;

  it('puts the current step at the row end while it runs', () => {
    const el = row(fixtureTask('A', { steps: [fixtureStep({ text: '旧的' }), fixtureStep({ text: '改 Composer', status: 'running' })] }));
    expect(part(el, 'end')).toBe('改 Composer');
    expect(part(el, 'sub')).toBeNull();
    expect(el.querySelector('.bot-task-mark')?.getAttribute('data-state')).toBe('running');
  });

  it('puts the waiting time at the end and the request below while it waits', () => {
    const el = row(fixtureTask('A', { state: 'waiting_user', request: { id: 'q', kind: 'choice', short: '要你选方案 A / B', since: FIXTURE_NOW - 40 * MIN } }));
    expect(part(el, 'end')).toBe('40m');
    expect(part(el, 'sub')).toBe('要你选方案 A / B');
  });

  it('puts the error below when it failed, and keeps the full text in a tip', () => {
    const error = 'Pages PDF export failed after the third page';
    const el = row(fixtureTask('A very long task title that the row cuts', { state: 'failed', error, endedAt: FIXTURE_NOW - 2 * MIN }));
    expect(part(el, 'sub')).toBe(error);
    expect(el.querySelector('.bot-task-row__sub')?.getAttribute('title')).toBe(error);
    expect(el.querySelector('.bot-task-row__title')?.getAttribute('title')).toBe('A very long task title that the row cuts');
    expect(el.textContent).toContain('failed');
  });

  it('shows only the time when it is done', () => {
    const el = row(fixtureTask('A', { state: 'done', result: 'Merged', endedAt: FIXTURE_NOW - 3 * 60 * MIN }));
    expect(part(el, 'end')).toBe('3h');
    expect(part(el, 'sub')).toBeNull();
  });
});

describe('BotTaskReceipt', () => {
  const receiptOf = (task: BotTaskDto) => ({ task: task.ref, botId: task.botId, sessionNodeId: task.sessionNodeId, title: task.title });

  it('says the same line as the Tasks row for the same task', () => {
    const cases = [
      fixtureTask('Run', { steps: [fixtureStep({ text: '改 CommentComposer', status: 'running' })] }),
      fixtureTask('Wait', { state: 'waiting_user', request: { id: 'q', kind: 'approval', short: 'npm test 要你批准', since: FIXTURE_NOW - MIN } }),
      fixtureTask('Fail', { state: 'failed', error: 'Export crashed', endedAt: FIXTURE_NOW - MIN }),
    ];
    for (const task of cases) {
      const r = render(<BotTaskRow task={task} hostBotId="builder" botFace={botFace} now={FIXTURE_NOW} onOpen={() => {}} />);
      const rowEl = r.container.querySelector('.bot-task-row')!;
      const rowLine = (rowEl.querySelector('.bot-task-row__end[data-place="step"]') ?? rowEl.querySelector('.bot-task-row__sub'))?.textContent;
      r.unmount();
      const c = render(<BotTaskReceipt receipt={receiptOf(task)} task={task} hostBotId="builder" botFace={botFace} onOpen={() => {}} />);
      const el = c.container.querySelector('.bot-task-receipt')!;
      const receiptLine = (el.querySelector('.bot-task-receipt__end[data-place="step"]') ?? el.querySelector('.bot-task-receipt__sub'))?.textContent;
      expect(receiptLine).toBe(rowLine);
      expect(rowLine).toBeTruthy();
      c.unmount();
    }
  });

  it('opens the task from anywhere on the row and has no request buttons', () => {
    const task = fixtureTask('Fix phone keyboard', { state: 'waiting_user', request: { id: 'q', kind: 'approval', short: 'npm test 要你批准', since: FIXTURE_NOW } });
    const onOpen = vi.fn();
    render(<BotTaskReceipt receipt={receiptOf(task)} task={task} hostBotId="builder" botFace={botFace} onOpen={onOpen} />);
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(1);
    fireEvent.click(screen.getByText('npm test 要你批准'));
    expect(onOpen).toHaveBeenCalledWith(task.ref);
    expect(screen.getByText('needs you')).toBeTruthy();
    expect(screen.getByTestId('avatar-builder')).toBeTruthy();
  });

  it('marks another Bot’s task, folds done to one line, and shows the title before the task arrives', () => {
    const done = fixtureTask('Review', { botId: 'reviewer', state: 'done', result: 'LGTM', endedAt: FIXTURE_NOW });
    const { container, rerender } = render(<BotTaskReceipt receipt={receiptOf(done)} task={done} hostBotId="builder" botFace={botFace} onOpen={() => {}} />);
    expect(screen.getByText("Reviewer's")).toBeTruthy();
    expect(screen.getByRole('button', { name: /Reviewer's/ })).toBeTruthy();
    expect(screen.getByText('done')).toBeTruthy();
    const mine = fixtureTask('Mine', { state: 'done', result: 'Merged', endedAt: FIXTURE_NOW });
    rerender(<BotTaskReceipt receipt={receiptOf(mine)} task={mine} hostBotId="builder" botFace={botFace} onOpen={() => {}} />);
    expect(container.querySelector('.bot-task-receipt')?.getAttribute('data-compact')).toBe('true');
    rerender(<BotTaskReceipt receipt={receiptOf(mine)} task={null} hostBotId="builder" botFace={botFace} onOpen={() => {}} />);
    expect(screen.getByText('Mine')).toBeTruthy();
    expect(container.querySelector('.bot-task-receipt__end')).toBeNull();
  });
});
