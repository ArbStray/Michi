import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { BotTaskSteps } from './BotTaskSteps';
import { fixtureStep, runningWithFiveDone } from './botTaskFixtures';

const stepsRegion = () => screen.getByRole('region', { name: 'Steps' });
/** The steps' texts top to bottom, fold lines left out. */
const lines = () => Array.from(stepsRegion().querySelectorAll('.bot-step:not(.bot-step--fold) .bot-step__text')).map((el) => el.textContent);
const marks = () => Array.from(stepsRegion().querySelectorAll('.bot-step:not(.bot-step--fold) > .bot-step__line > .bot-step__mark')).map((el) => el.getAttribute('data-mark'));

describe('BotTaskSteps', () => {
  it('while running shows the steps not done and the latest 3 done, newest on top, then "2 earlier"', () => {
    render(<BotTaskSteps steps={runningWithFiveDone()} state="running" />);
    expect(lines()).toEqual(['跑 npm test', '加测试：3 个用例', '改 inputmode：改好了', '找原因：inputmode 不对']);
    expect(marks()).toEqual(['running', 'done', 'done', 'done']);
    const fold = screen.getByRole('button', { name: '2 earlier' });
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(fold);
    expect(lines()).toEqual(['跑 npm test', '加测试：3 个用例', '改 inputmode：改好了', '找原因：inputmode 不对', '复现：手机上能复现', '读代码：找到 Composer']);
  });

  it('has no fold when the latest steps are all of them', () => {
    render(<BotTaskSteps steps={[fixtureStep({ text: 'a' }), fixtureStep({ text: 'b', status: 'running' })]} state="running" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('while waiting puts the card right under the waiting step and folds every done step', () => {
    const steps = [
      fixtureStep({ text: '读 schema', result: '有 3 张表' }),
      fixtureStep({ text: '写迁移草稿' }),
      fixtureStep({ text: '定方案', status: 'waiting', requestId: 'q1' }),
    ];
    render(<BotTaskSteps steps={steps} state="waiting_user" request={{ id: 'q1', kind: 'choice', short: '要你选方案 A / B', since: 0 }}
      requestSlot={<div role="group" aria-label="Pick a plan">card</div>} />);
    const waitingStep = stepsRegion().querySelector('.bot-step[data-status="waiting"]')!;
    expect(within(waitingStep as HTMLElement).getByRole('group', { name: 'Pick a plan' })).toBeTruthy();
    expect(screen.getAllByRole('group', { name: 'Pick a plan' })).toHaveLength(1);
    expect(lines()).toEqual(['定方案']);
    expect(marks()).toEqual(['waiting']);
    expect(stepsRegion().querySelector('.agent-glyph-run')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '2 steps done' }));
    expect(lines()).toEqual(['定方案', '写迁移草稿', '读 schema：有 3 张表']);
  });

  it('when done folds everything into "N steps · done" and keeps the result below', () => {
    const steps = runningWithFiveDone().map((s) => ({ ...s, status: 'done' as const }));
    render(<BotTaskSteps steps={steps} state="done" result="inputmode 改成 text，手机键盘发完收起。" />);
    expect(lines()).toEqual([]);
    expect(screen.getByText('inputmode 改成 text，手机键盘发完收起。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '6 steps · done' }));
    expect(lines()).toHaveLength(6);
    expect(lines()[0]).toBe('跑 npm test');
  });

  it('writes Latin steps with ": " and CJK steps with "："', () => {
    render(<BotTaskSteps steps={[fixtureStep({ text: 'Read diff', result: '2 files' }), fixtureStep({ text: '复查', result: 'ok' })]} state="running" />);
    expect(lines()).toEqual(['复查：ok', 'Read diff: 2 files']);
  });

  it('never spins a step of a task that stopped, and renders nothing without steps', () => {
    const { rerender, container } = render(<BotTaskSteps steps={[fixtureStep({ text: 'x', status: 'running' })]} state="stopped" />);
    expect(marks()).toEqual(['still']);
    rerender(<BotTaskSteps steps={[]} state="running" />);
    expect(container.innerHTML).toBe('');
  });
});
