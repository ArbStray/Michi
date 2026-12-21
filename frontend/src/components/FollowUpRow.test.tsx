import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { FollowUpRow } from './FollowUpRow';

describe('FollowUpRow', () => {
  it('pressing Shift+B also branches (case-insensitive)', () => {
    const onBranch = vi.fn();
    render(
      <FollowUpRow
        index={0}
        question="hello"
        onContinue={vi.fn()}
        onBranch={onBranch}
      />,
    );
    const textBtn = screen.getByRole('button', { name: /Continue follow-up/i });
    fireEvent.keyDown(textBtn, { key: 'B' });
    expect(onBranch).toHaveBeenCalledWith('hello');
  });

  it('reads Branched once branched, and can still branch again', () => {
    const onBranch = vi.fn();
    const props = { index: 0, question: 'hello', onContinue: vi.fn(), onBranch };
    const { rerender } = render(<FollowUpRow {...props} />);
    rerender(<FollowUpRow {...props} branched />);
    const button = screen.getByRole('button', { name: /Branch follow-up/i });
    // Branched without a tap on this row (another window, a reload): the glyph lands settled, no swap.
    expect(button.querySelectorAll('svg')).toHaveLength(1);
    expect(button.textContent).toBe('Branched');
    expect(button.closest('.t-followup-row')?.getAttribute('data-branched')).toBe('true');
    fireEvent.click(button);
    expect(onBranch).toHaveBeenCalledWith('hello');
  });

  it.each([0, 1])('cross-fades the branch glyph only for a tap (click detail %i)', detail => {
    const props = { index: 0, question: 'Next?', onBranch: vi.fn(), onContinue: vi.fn() };
    const { rerender } = render(<FollowUpRow {...props} />);
    const button = screen.getByRole('button', { name: /Branch follow-up/i });
    fireEvent.click(button, { detail });
    rerender(<FollowUpRow {...props} branched />);
    expect(button.querySelectorAll('svg')).toHaveLength(detail ? 2 : 1);
  });

  it('offers no Branch where the conversation branches only from selected text: no button, no B key', () => {
    const onContinue = vi.fn();
    render(<FollowUpRow index={0} question="hello" onContinue={onContinue} />);
    expect(screen.queryByRole('button', { name: /Branch follow-up/i })).toBeNull();
    const text = screen.getByRole('button', { name: 'Continue follow-up in current pane: hello' });
    fireEvent.keyDown(text, { key: 'b' });
    fireEvent.click(text);
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it('does not trigger actions while disabled', () => {
    const onContinue = vi.fn();
    const onBranch = vi.fn();
    render(
      <FollowUpRow
        index={0}
        question="hello"
        disabled
        onContinue={onContinue}
        onBranch={onBranch}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Continue follow-up/i }));
    fireEvent.click(screen.getByRole('button', { name: /Branch follow-up/i }));
    fireEvent.keyDown(screen.getByRole('button', { name: /Continue follow-up/i }), { key: 'b' });
    expect(onContinue).not.toHaveBeenCalled();
    expect(onBranch).not.toHaveBeenCalled();
  });
});
