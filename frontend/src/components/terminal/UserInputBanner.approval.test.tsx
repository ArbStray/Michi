import { render, screen, fireEvent, within } from '@testing-library/react';
import { vi, describe, it, expect, afterEach } from 'vitest';
import type { UserInputApproval } from 'michi-shared';
import UserInputBanner, { ResolvedUserInput } from './UserInputBanner';
import type { UserInputRequest } from '../../state/chatTypes';

vi.mock('../../state/prefs', () => ({
  usePrefs: () => ({ prefs: { reduceMotion: false } }),
  usePagePalette: () => 'bone',
  useDiffViewPrefs: () => ({ layout: 'split', wrap: false, ignoreWhitespace: true }),
}));

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const QUESTION = 'Create scheduled job “Digest”?\nWorkspace: Research\nPermissions: Trust: tools run without asking for approval\nPrompt: “Summarize.”';

const create: UserInputApproval = {
  approve: 'Create', decline: 'Cancel', verb: 'Create', subject: 'Digest',
  week: { days: [1, 2, 3, 4, 5], time: '18:30', zone: 'GMT+9' },
  facts: [
    { icon: 'next', text: 'First run today · in 3h52m' },
    { icon: 'permissions', strong: 'Trust', text: 'runs tools without asking', tone: 'warn' },
    { icon: 'workspace', text: 'Research' },
  ],
  body: { text: 'Summarize.' },
  note: 'This conversation read outside content',
};

const request = (approval: UserInputApproval, extra: Partial<UserInputRequest> = {}, labels = [approval.approve, approval.decline]): UserInputRequest => ({
  requestId: 1,
  questions: [{ id: 'q1', question: QUESTION, header: 'Schedule', options: labels.map((label) => ({ label })), multiSelect: false, approval }],
  answers: [],
  ...extra,
});

describe('UserInputBanner approvals', () => {
  it('shows a long instructions change immediately, with expandable unchanged context and one Save action', () => {
    const before = Array.from({ length: 40 }, (_, i) => `Keep rule ${i + 1}.`);
    const after = [...before];
    before[20] = '- Read the regional copy.';
    after[20] = '- Write the regional copy.';
    const question = `Change instructions for “Dashboard”?\nInstructions: “${before.join('\n')}” → “${after.join('\n')}”`;
    const input = request({ approve: 'Save', decline: 'Cancel', verb: 'Change instructions', subject: 'Dashboard' });
    input.questions[0].question = question;
    const onSubmit = vi.fn();
    const { container } = render(<UserInputBanner userInput={input} onSubmit={onSubmit} onSkip={vi.fn()} />);

    const diff = container.querySelector('.diff-view');
    expect(diff?.getAttribute('data-layout')).toBe('unified');
    expect(diff?.getAttribute('data-wrap')).toBe('on');
    expect(diff?.querySelector('[data-kind="del"] .diff-view__code')?.textContent).toBe(before[20]);
    expect(diff?.querySelector('[data-kind="add"] .diff-view__code')?.textContent).toBe(after[20]);
    expect(screen.getByLabelText('1 line added, 1 line removed')).toBeTruthy();
    expect(screen.queryByText('Keep rule 1.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show 17 lines' }));
    expect(screen.getByText('Keep rule 1.')).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith([{ id: 'q1', question, answer: 'Save' }]);
  });

  it('keeps whitespace changes visible and treats markup as text', () => {
    const input = request({ approve: 'Save', decline: 'Cancel' });
    input.questions[0].question = 'Change instructions?\nInstructions: “  Keep <script>alert(1)</script>” → “    Keep <script>alert(1)</script>”';
    const { container } = render(<UserInputBanner userInput={input} onSubmit={vi.fn()} onSkip={vi.fn()} />);
    expect(container.querySelector('[data-kind="del"] .diff-view__code')?.textContent).toBe('  Keep <script>alert(1)</script>');
    expect(container.querySelector('[data-kind="add"] .diff-view__code')?.textContent).toBe('    Keep <script>alert(1)</script>');
    expect(container.querySelector('.diff-view script')).toBeNull();
  });

  it('shows a large rewrite immediately while retaining the viewer’s row windowing', () => {
    const before = Array.from({ length: 510 }, (_, i) => `Old rule ${i + 1}.`).join('\n');
    const after = Array.from({ length: 510 }, (_, i) => `Replacement ${i + 1}.`).join('\n');
    const input = request({ approve: 'Save', decline: 'Cancel' });
    input.questions[0].question = `Change instructions?\nInstructions: “${before}” → “${after}”`;
    const { container } = render(<UserInputBanner userInput={input} onSubmit={vi.fn()} onSkip={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Load diff' })).toBeNull();
    expect(screen.getByLabelText('510 lines added, 510 lines removed')).toBeTruthy();
    expect(container.querySelector('.diff-view__code')?.textContent).toBe('Old rule 1.');
    const chunks = container.querySelectorAll('[data-diff-chunk]');
    expect(chunks.length).toBeGreaterThan(2);
    expect(container.querySelectorAll('[data-diff-chunk][data-rendered]')).toHaveLength(2);
  });

  it('answers with one press of the choice: no options to pick, no Send, Skip or Other', () => {
    const onSubmit = vi.fn();
    render(<UserInputBanner userInput={request(create)} onSubmit={onSubmit} onSkip={vi.fn()} />);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull();
    expect(screen.queryByPlaceholderText(/Other/)).toBeNull();
    const group = within(screen.getByRole('group', { name: 'Create Digest' }));
    const choices = group.getAllByRole('button');
    expect(choices).toEqual([group.getByRole('button', { name: 'Cancel' }), group.getByRole('button', { name: 'Create' })]);
    expect(choices[1].className).toContain('ui-btn--primary');
    expect(document.activeElement).not.toBe(choices[1]);
    fireEvent.click(choices[1], { detail: 1 });
    expect(onSubmit).toHaveBeenCalledWith([{ id: 'q1', question: QUESTION, answer: 'Create' }]);
    fireEvent.click(choices[0], { detail: 1 });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('draws what it approves: the week strip, the facts as chips, what runs unasked in the waiting tone, the prompt and why it asks', () => {
    const { container } = render(<UserInputBanner userInput={request(create)} onSubmit={vi.fn()} onSkip={vi.fn()} />);
    expect(container.querySelector('.ask-approval-title')?.textContent).toBe('Create Digest');
    expect(screen.getByText('Monday, Tuesday, Wednesday, Thursday, Friday at 18:30 GMT+9')).toBeTruthy();
    expect([...container.querySelectorAll('.ask-approval-week > [data-on]')].map((day) => day.textContent)).toEqual(['M', 'T', 'W', 'T', 'F']);
    const trust = screen.getByText('Trust').closest('.ask-approval-fact');
    expect(trust?.getAttribute('data-tone')).toBe('warn');
    expect(screen.getByText('First run today · in 3h52m')).toBeTruthy();
    expect(screen.getByText('Summarize.')).toBeTruthy();
    expect(screen.getByText('This conversation read outside content')).toBeTruthy();
  });

  it('ignores a click that lands as a fresh card arrives', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const onSubmit = vi.fn();
    render(<UserInputBanner userInput={request(create, { receivedAt: Date.now() })} onSubmit={onSubmit} onSkip={vi.fn()} />);
    const approve = screen.getByRole('button', { name: 'Create' });
    fireEvent.click(approve, { detail: 1 });
    expect(onSubmit).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 500);
    fireEvent.click(approve, { detail: 1 });
    expect(onSubmit).toHaveBeenCalledWith([{ id: 'q1', question: QUESTION, answer: 'Create' }]);
  });

  it('a delete approves in the danger style; another choice sits after the approving one; a bare approval keeps the question layout', () => {
    const { unmount } = render(<UserInputBanner userInput={request({ approve: 'Delete', decline: 'Cancel', danger: true })} onSubmit={vi.fn()} onSkip={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Delete' }).getAttribute('data-danger')).toBe('true');
    // No presentation: the question's own facts layout reads its lines.
    expect(screen.getByText('Create scheduled job “Digest”?')).toBeTruthy();
    expect(screen.getByText('Research')).toBeTruthy();
    unmount();
    render(<UserInputBanner userInput={request({ approve: 'Send', decline: "Don't send" }, {}, ['Send', 'Send, and stop asking for this conversation', "Don't send"])}
      onSubmit={vi.fn()} onSkip={vi.fn()} />);
    const named = (name: string) => screen.getByRole('button', { name });
    expect(screen.getAllByRole('button')).toEqual([named("Don't send"), named('Send'), named('Send, and stop asking for this conversation')]);
  });

  it('read only: no buttons', () => {
    render(<UserInputBanner userInput={request(create)} readOnly onSubmit={vi.fn()} onSkip={vi.fn()} />);
    expect(screen.queryAllByRole('button')).toEqual([]);
  });

  it('the receipt names what it acted on; a decline takes the quiet mark', () => {
    const answered = (answer: string) => ({ ...request(create), resolved: true, answers: [{ id: 'q1', question: QUESTION, answer }] });
    const { container, unmount } = render(<ResolvedUserInput userInput={answered('Create')} />);
    expect(container.querySelector('.ask-qa-question')?.textContent).toBe('Digest');
    expect(container.querySelector('.ask-qa-answer')?.textContent).toBe('Create');
    expect(container.querySelector('.ask-qa-check')).toBeTruthy();
    unmount();
    const declined = render(<ResolvedUserInput userInput={answered('Cancel')} />);
    expect(declined.container.querySelector('.ask-qa-check')).toBeNull();
    expect(declined.container.querySelector('.ask-qa-mark--dot')).toBeTruthy();
  });
});
