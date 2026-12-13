import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MessageBlock } from './MessageBlock';
import type { ChatMessage } from '../../state/chatTypes';
import { rememberRuntimeLabels, resetSkillCatalogs } from '../../state/skillCatalog';

const message: ChatMessage = { id: 'answer', role: 'assistant', text: '', toolCalls: [], streaming: false };
afterEach(resetSkillCatalogs);

/** Opens the ▾ beside the line's action and presses one of the other ways to recover. */
function choose(name: string) {
  fireEvent.click(screen.getByRole('button', { name: 'More recovery actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name }));
}

describe('failed turn explanation', () => {
  it.each([
    [undefined, 'Turn failed', 'Retry'],
    ['provider_overloaded', 'Claude is overloaded · this turn', 'Retry'],
    ['provider_forbidden', 'Claude refused the request (403)', null],
    ['turn_outcome_unknown', 'Couldn’t reach Michi · the message may not have arrived', 'Check original turn'],
  ])('explains %s in one line with one action, folding raw details once the cause is named', (errorKind, words, action) => {
    const onRetry = vi.fn();
    const onRetryOnModel = vi.fn();
    const { container } = render(<MessageBlock
      m={message} index={0} isDark={false} showThoughts={false} density="comfortable" copyText={() => ''}
      isErrorTail errorKind={errorKind} errorMessage={'API Error: 529\n{"error":"raw detail"}'}
      runtimeId="claude" onRetry={onRetry} retryModels={[{ id: 'sonnet', label: 'Sonnet' }]} onRetryOnModel={onRetryOnModel}
    />);
    expect(screen.getByTestId('error-tail-words').textContent).toBe(words);
    // Red is the words' and their mark's; where the failure was is quiet.
    expect(container.querySelector('.error-tail__what')?.textContent).toBe(words.split(' · ')[0]);
    const details = screen.queryByRole('button', { name: 'Details' });
    if (errorKind === undefined) {
      // Unclassified: the message is the only explanation, so it stays in view.
      expect(details).toBeNull();
      expect(container.querySelector('.error-tail__raw')?.textContent).toContain('{"error":"raw detail"}');
    } else {
      expect(details!.getAttribute('aria-expanded')).toBe('false');
      expect(container.textContent).not.toContain('{"error":"raw detail"}');
      fireEvent.click(details!);
      expect(details!.getAttribute('aria-expanded')).toBe('true');
      expect(document.getElementById(details!.getAttribute('aria-controls')!)?.querySelector('pre')?.textContent)
        .toBe('API Error: 529\n{"error":"raw detail"}');
    }
    // One action in the line, a plain Button; the answer's meta line does not repeat it.
    const own = [...container.querySelectorAll('.error-tail__action > button:first-child')];
    expect(own.map((button) => button.textContent)).toEqual(action ? [action] : []);
    for (const button of own) expect(button.className).toBe('ui-btn ui-btn--sm');
    expect(screen.queryByRole('button', { name: /Retry this turn/ })).toBeNull();
    // The other models to retry on wait behind the one ▾.
    expect(!!screen.queryByRole('button', { name: 'More recovery actions' })).toBe(errorKind === 'provider_overloaded');
    if (errorKind === 'provider_overloaded') {
      choose('Retry on Sonnet');
      expect(onRetryOnModel).toHaveBeenCalledExactlyOnceWith('sonnet');
      expect(onRetry).not.toHaveBeenCalled();
    }
    if (action) {
      fireEvent.click(screen.getByTestId('error-tail-retry'));
      expect(onRetry).toHaveBeenCalledOnce();
    }
  });

  it('offers no ▾ without another model or without a retry action', () => {
    const props = { m: message, index: 0, isDark: false, showThoughts: false, density: 'comfortable' as const,
      copyText: () => '', isErrorTail: true, errorKind: 'provider_overloaded', onRetryOnModel: vi.fn() };
    const { rerender } = render(<MessageBlock {...props} onRetry={vi.fn()} retryModels={[]} />);
    expect(screen.queryByRole('button', { name: 'More recovery actions' })).toBeNull();
    rerender(<MessageBlock {...props} retryModels={[{ id: 'sonnet', label: 'Sonnet' }]} />);
    expect(screen.queryByRole('button', { name: 'More recovery actions' })).toBeNull();
    expect(screen.queryByTestId('error-tail-retry')).toBeNull();
  });

  it('keeps what an interrupted turn kept under Details, and Test connection behind the ▾ beside Resume', () => {
    const { container } = render(<MessageBlock m={{ ...message, text: 'Partial output.' }} index={0} isDark={false} showThoughts={false}
      density="comfortable" copyText={() => ''} isErrorTail errorKind="auth" runtimeId="claude" onRetry={() => {}}
      errorMessage="Claude authentication failed." onTestConnection={async () => ({ ok: true })} />);
    expect(screen.getByTestId('error-tail-words').textContent).toBe('Claude credentials expired · sign in again, then resume');
    expect(screen.getByTestId('error-tail-retry').textContent).toBe('Resume');
    // The line is the whole of it at rest: no paragraph, no second button.
    expect(container.querySelector('.error-tail')!.querySelectorAll('button')).toHaveLength(3);
    expect(container.textContent).not.toMatch(/tool calls may already have taken effect/);
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(container.querySelector('.error-tail__body')?.textContent).toMatch(/The output above is kept and its tool calls may already have taken effect\./);
    // An interrupted turn's raw error is not shown: the line already says why.
    expect(container.querySelector('.error-tail__body pre')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More recovery actions' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Test connection']);
  });

  it('explains an unsupported connection test and the next action inline', async () => {
    render(<MessageBlock m={message} index={0} isDark={false} showThoughts={false} density="comfortable" copyText={() => ''}
      isErrorTail errorKind="connection" runtimeId="claude" onRetry={() => {}}
      onTestConnection={async () => ({ ok: false, code: 'unsupported' })} />);
    choose('Test connection');
    expect(await screen.findByText('Claude has no connection test. Select Retry to resend this turn.')).toBeTruthy();
  });

  it('says a connection test is running, and holds the ▾ until it answers', async () => {
    let finish!: (result: { ok: boolean }) => void;
    render(<MessageBlock m={message} index={0} isDark={false} showThoughts={false} density="comfortable" copyText={() => ''}
      isErrorTail errorKind="connection" runtimeId="claude" onRetry={() => {}}
      onTestConnection={() => new Promise((resolve) => { finish = resolve; })} />);
    choose('Test connection');
    expect((await screen.findByRole('status')).textContent).toBe('Testing the connection to Claude…');
    expect((screen.getByRole('button', { name: 'More recovery actions' }) as HTMLButtonElement).disabled).toBe(true);
    finish({ ok: true });
    expect(await screen.findByText('Connection restored — select Retry to resend.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'More recovery actions' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it.each(['connection', 'auth'])('uses the registered runtime label for %s, including the connection probe', async (errorKind) => {
    rememberRuntimeLabels('local', [{ id: 'acme', label: 'Acme Agent' }]);
    const { container } = render(<MessageBlock
      m={message} index={0} isDark={false} showThoughts={false} density="comfortable" copyText={() => ''}
      isErrorTail errorKind={errorKind} runtimeId="acme" onRetry={() => {}}
      onTestConnection={async () => ({ ok: false, detail: 'private diagnostic' })}
    />);
    expect(container.textContent).toContain('Acme Agent');
    expect(container.textContent).not.toContain('Kiro');
    choose('Test connection');
    expect(await screen.findByText('Connection to Acme Agent not confirmed')).toBeTruthy();
    expect(container.querySelector('details')?.open).toBe(false);
  });
});
