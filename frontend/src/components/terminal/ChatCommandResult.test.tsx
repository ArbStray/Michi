import { act, fireEvent, render, screen } from '@testing-library/react';
import { ChatCommandResult, COMMAND_RESULT_DISMISS_MS } from './ChatCommandResult';

describe('ChatCommandResult', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('dismisses a completed result after a moment, but keeps a running one', () => {
    const onDismiss = vi.fn();
    const { rerender } = render(<ChatCommandResult result={{ command: 'compact', status: 'running', message: 'Running…' }} onDismiss={onDismiss} />);
    act(() => { vi.advanceTimersByTime(COMMAND_RESULT_DISMISS_MS * 2); });
    expect(onDismiss).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
    const card = screen.getByText('Running…').closest('details');
    rerender(<ChatCommandResult result={{ command: 'compact', status: 'completed', message: 'Compacted 923.7k → 27.7k tokens.' }} onDismiss={onDismiss} />);
    expect(screen.getByText(/Compacted 923/).closest('details')).toBe(card);
    act(() => { vi.advanceTimersByTime(COMMAND_RESULT_DISMISS_MS); });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('keeps a failure until it is dismissed', () => {
    const onDismiss = vi.fn();
    render(<ChatCommandResult result={{ command: 'compact', status: 'error', message: 'Compaction failed' }} onDismiss={onDismiss} />);
    act(() => { vi.advanceTimersByTime(COMMAND_RESULT_DISMISS_MS * 2); });
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

it('releases the result’s layout immediately and leaves a noninteractive fading copy', () => {
  const original = Element.prototype.animate;
  const animation = { onfinish: () => {} };
  const animate = vi.fn(() => animation);
  Element.prototype.animate = animate as unknown as Element['animate'];
  const onDismiss = vi.fn();
  const content = (shown: boolean) => <div className="terminal-composer"><ChatCommandResult
    result={shown ? { command: 'compact', status: 'completed', message: 'Done' } : undefined} onDismiss={onDismiss} /></div>;
  try {
    const view = render(content(true));
    const card = view.container.querySelector('details')!;
    card.getBoundingClientRect = () => new DOMRect(0, 100, 200, 40);
    fireEvent.pointerDown(card);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledOnce();
    view.rerender(content(false));
    const ghost = view.container.querySelector('details[inert]');
    expect(ghost?.textContent).toContain('Done');
    expect(animate.mock.contexts).toContain(ghost);
    animation.onfinish();
    expect(ghost?.isConnected).toBe(false);
  } finally { Element.prototype.animate = original; }
});
