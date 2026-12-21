import { describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { BotTaskPlacementContext } from './BotMode';
import { BotTaskDetail } from './BotTaskDetail';
import type { BotFaceLookup } from './botTaskParts';
import { FIXTURE_NOW, fixtureStep, fixtureTask, runningWithFiveDone } from './botTaskFixtures';

const NAMES: Record<string, string> = { builder: 'Builder', reviewer: 'Reviewer' };
const botFace: BotFaceLookup = (id) => (NAMES[id] ? { name: NAMES[id], avatar: <span data-testid={`avatar-${id}`} /> } : null);

function detail(props: Partial<ComponentProps<typeof BotTaskDetail>> = {}) {
  const calls = { back: vi.fn(), stop: vi.fn(), done: vi.fn(), beside: vi.fn(), close: vi.fn(), bot: vi.fn(), source: vi.fn() };
  const view = render(
    <BotTaskDetail task={fixtureTask('Fix phone keyboard', { steps: runningWithFiveDone(), goal: '手机上评论发完，键盘要收起' })}
      hostBotId="builder" botFace={botFace} onBack={calls.back} onStop={calls.stop} onMarkDone={calls.done}
      onOpenBeside={calls.beside} onClose={calls.close} onOpenBot={calls.bot}
      source={{ botId: 'builder', parentTitle: null }} onOpenSource={calls.source} {...props} />,
  );
  return { ...view, calls };
}

describe('BotTaskDetail', () => {
  it('heads a running task with Back, Stop, Mark done, open beside and Close', () => {
    const { calls } = detail();
    fireEvent.click(screen.getByRole('button', { name: 'Tasks' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open beside the main chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect([calls.back, calls.stop, calls.done, calls.beside, calls.close].map((f) => f.mock.calls.length)).toEqual([1, 1, 1, 1, 1]);
    expect(screen.getByRole('heading', { name: 'Fix phone keyboard' })).toBeTruthy();
    expect(screen.getByText('手机上评论发完，键盘要收起')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Steps' })).toBeTruthy();
  });

  it('offers no Stop when it waits and no Mark done when it is done; Back names the task before', () => {
    const { unmount } = detail({ backLabel: 'Migrate 0132', task: fixtureTask('A', { state: 'waiting_user' }) });
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Mark done' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Migrate 0132' })).toBeTruthy();
    unmount();
    render(<BotTaskDetail task={fixtureTask('A', { state: 'done', result: 'ok', endedAt: FIXTURE_NOW })} hostBotId="builder" botFace={botFace}
      onBack={() => {}} onMarkDone={() => {}} onOpenBot={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Mark done' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open beside the main chat' })).toBeNull();
  });

  it('offers Mark done on a stopped task (owner 2026-12-18)', () => {
    const { calls } = detail({ task: fixtureTask('A', { state: 'stopped' }) });
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
    expect(calls.done).toHaveBeenCalledTimes(1);
  });

  it('marks another Bot’s task with its owner chip, which opens that Bot', () => {
    const { calls } = detail({ task: fixtureTask('Review keyboard fix', { botId: 'reviewer' }), source: { botId: 'builder', parentTitle: 'Fix phone keyboard' } });
    const chip = screen.getByRole('button', { name: "Reviewer's" });
    fireEvent.click(chip);
    expect(calls.bot).toHaveBeenCalledWith('reviewer');
    expect(within(chip).getByTestId('avatar-reviewer')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /From Fix phone keyboard/ }));
    expect(calls.source).toHaveBeenCalledOnce();
  });

  it('shows no owner chip on the host’s own task, and names the main chat as its source', () => {
    detail();
    expect(screen.queryByRole('button', { name: "Builder's" })).toBeNull();
    expect(screen.getByRole('button', { name: /From Builder · main chat/ })).toBeTruthy();
  });

  it('puts the request card under the waiting step once, and the conversation after the Steps', () => {
    const task = fixtureTask('Migrate 0132', {
      state: 'waiting_user',
      steps: [fixtureStep({ text: '读 schema' }), fixtureStep({ text: '定方案', status: 'waiting', requestId: 'q1' })],
      request: { id: 'q1', kind: 'choice', short: '要你选方案 A / B', since: FIXTURE_NOW },
    });
    const { container } = detail({ task, requestSlot: <div role="group" aria-label="Pick a plan" />, conversation: <div data-testid="conversation" /> });
    expect(screen.getAllByRole('group', { name: 'Pick a plan' })).toHaveLength(1);
    expect(container.querySelector('.bot-step[data-status="waiting"] [aria-label="Pick a plan"]')).toBeTruthy();
    const steps = screen.getByRole('region', { name: 'Steps' });
    expect(steps.compareDocumentPosition(screen.getByTestId('conversation')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('names the task once in a pane, whose caption shows it, with its state and actions on one row', () => {
    const task = fixtureTask('Review keyboard fix', { botId: 'reviewer' });
    const { container } = render(
      <BotTaskPlacementContext.Provider value="pane">
        <BotTaskDetail task={task} hostBotId="builder" botFace={botFace} onStop={() => {}} onMarkDone={() => {}} onOpenBot={() => {}} />
      </BotTaskPlacementContext.Provider>,
    );
    const heads = container.querySelectorAll('.bot-task-detail__head');
    expect(heads).toHaveLength(1);
    expect(container.querySelector('.bot-task-detail__titlebar')).toBeNull();
    const head = heads[0] as HTMLElement;
    // Still named for a screen reader, but not drawn a second time under the caption.
    expect(within(head).getByRole('heading', { name: 'Review keyboard fix' }).className).toBe('sr-only');
    expect(within(head).getByText('running')).toBeTruthy();
    expect(within(head).getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(within(head).getByRole('button', { name: 'Mark done' })).toBeTruthy();
    // The caption says whose it is: no owner chip under it.
    expect(screen.queryByRole('button', { name: "Reviewer's" })).toBeNull();
    expect(screen.queryByText("Reviewer's")).toBeNull();
  });

  it('keeps the owner chip on a phone page, which has no caption', () => {
    render(
      <BotTaskPlacementContext.Provider value="page">
        <BotTaskDetail task={fixtureTask('Review keyboard fix', { botId: 'reviewer' })} hostBotId="builder" botFace={botFace} onOpenBot={() => {}} />
      </BotTaskPlacementContext.Provider>,
    );
    expect(screen.getByRole('button', { name: "Reviewer's" })).toBeTruthy();
  });

  it('shows a phone page’s title beside its actions, with no empty row above it', () => {
    const { container } = render(
      <BotTaskPlacementContext.Provider value="page">
        <BotTaskDetail task={fixtureTask('Fix phone keyboard')} hostBotId="builder" botFace={botFace} onMarkDone={() => {}} onOpenBot={() => {}} />
      </BotTaskPlacementContext.Provider>,
    );
    const head = container.querySelector('.bot-task-detail__head') as HTMLElement;
    expect(within(head).getByRole('heading', { name: 'Fix phone keyboard' }).className).toBe('bot-task-detail__title');
    expect(within(head).getByRole('button', { name: 'Mark done' })).toBeTruthy();
    expect(container.querySelector('.bot-task-detail__titlebar')).toBeNull();
  });

  it('puts the card above the conversation when no step waits on it, and hands the lead to a conversation that places it', () => {
    const task = fixtureTask('A', { state: 'waiting_user', request: { id: 'q1', kind: 'approval', short: 'x', since: FIXTURE_NOW } });
    detail({ task, requestSlot: <div role="group" aria-label="Approve" />, conversation: (lead) => <div data-testid="transcript">{lead}</div> });
    expect(within(screen.getByTestId('transcript')).getByRole('group', { name: 'Approve' })).toBeTruthy();
  });
});
