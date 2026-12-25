import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import PermissionBanner from './PermissionBanner';

const layout = vi.hoisted(() => ({ phone: false }));
vi.mock('../../hooks/usePhoneLayout', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../hooks/usePhoneLayout')>()),
  usePhoneLayout: () => layout.phone,
}));
afterEach(() => { layout.phone = false; });
const labels = () => screen.getAllByRole('button').map((button) => button.textContent);

describe('PermissionBanner source label', () => {
  it('on the desktop draws Allow once as the one primary, Deny beside it, and the lasting choices as small words (owner 2026-12-23)', () => {
    render(<PermissionBanner permission={{ title: 'Bash', options: [
      { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
      { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
      { optionId: 'always', kind: 'allow_always', name: 'Always' },
      { optionId: 'trust', kind: 'allow_session', name: 'Trust' },
    ] }} onRespond={vi.fn()} />);
    expect(labels()).toEqual(['Allow once', 'Deny', 'Always allow this tool in this chat', 'Trust all tools for this session']);
    // Allow once comes first now, and still nothing takes focus by itself (UX-AG-02).
    expect(document.activeElement).toBe(document.body);
    const [once, deny, always, trust] = screen.getAllByRole('button');
    expect(once.className).toContain('ui-btn--primary');
    expect(deny.className).not.toContain('ui-btn--primary');
    expect([always, trust].every((button) => button.classList.contains('t-permission-decision--lasting') && button.classList.contains('ui-btn--ghost'))).toBe(true);
    // Always allow names its reach, so its line goes; Trust keeps its own.
    expect(screen.queryByText('Always allow covers this tool in this chat only.')).toBeNull();
    expect(always.hasAttribute('aria-describedby')).toBe(false);
    expect(trust.getAttribute('aria-describedby')).toBe(screen.getByText('Trust covers all tools until this session is recreated or its permissions change.').id);
  });

  it.each([
    ['allow_always', 'Always allow covers this tool in this chat only.'],
    ['allow_session', 'Trust covers all tools until this session is recreated or its permissions change.'],
  ] as const)('on the phone explains %s before its buttons', (kind, note) => {
    layout.phone = true;
    render(<PermissionBanner permission={{ title: 'Bash', options: [
      { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
      { optionId: 'allow', kind, name: 'Allow' },
    ] }} onRespond={vi.fn()} />);
    const explanation = screen.getByText(note);
    const buttons = screen.getAllByRole('button');
    expect(explanation.compareDocumentPosition(buttons[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(buttons[1].getAttribute('aria-describedby')).toBe(explanation.id);
    // The declines and the grants are two groups (index.css sets them apart, .t-permission-choices).
    expect(buttons[0].closest('.t-permission-group--deny')).not.toBeNull();
    expect(buttons[1].closest('.t-permission-group--allow')).not.toBeNull();
  });

  it('puts a Bot’s reason beside the command, above the one set of buttons (D10, D16)', () => {
    render(<PermissionBanner permission={{ title: 'Bash', detail: 'npm test', options: [
      { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
      { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
    ] }} note={<span>Builder suggests Allow: Only local tests.</span>} onRespond={vi.fn()} />);
    const note = screen.getByText('Builder suggests Allow: Only local tests.');
    const command = screen.getByText('npm test');
    expect(command.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(note.compareDocumentPosition(screen.getAllByRole('button')[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('on the phone gives Always and Trust separate notes when both choices are offered', () => {
    layout.phone = true;
    render(<PermissionBanner permission={{ title: 'Bash', options: [
      { optionId: 'always', kind: 'allow_always', name: 'Always' },
      { optionId: 'trust', kind: 'allow_session', name: 'Trust' },
    ] }} onRespond={vi.fn()} />);
    expect(screen.getByText('Always allow covers this tool in this chat only.')).toBeTruthy();
    expect(screen.getByText('Trust covers all tools until this session is recreated or its permissions change.')).toBeTruthy();
  });

  it.each([false, true])('preserves existing input focus when mounted (readOnly=%s)', (readOnly) => {
    const { rerender } = render(<><input aria-label="Message" />{null}</>);
    const input = screen.getByRole('textbox', { name: 'Message' });
    input.focus();
    rerender(<><input aria-label="Message" /><PermissionBanner
      permission={{ requestId: 1, title: 'Approve bash?', options: [
        { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
      ] }}
      onRespond={vi.fn()}
      readOnly={readOnly}
    /></>);
    expect(document.activeElement).toBe(input);
    expect(screen.getByRole('status').textContent).toContain('Approve bash?');
    if (readOnly) {
      expect(screen.queryByRole('button')).toBeNull();
      expect(screen.getByRole('status').textContent).toContain('Viewing only');
    } else {
      const allow = screen.getByRole('button', { name: 'Allow once' });
      expect(allow.tabIndex).toBe(0);
      allow.focus();
      expect(document.activeElement).toBe(allow);
    }
  });

  it('offers all four choices without approval shortcuts', () => {
    const onRespond = vi.fn();
    render(<PermissionBanner permission={{ requestId: 4, title: 'shell', options: [
      { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
      { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
      { optionId: 'tool', kind: 'allow_always', name: 'Always allow this tool' },
      { optionId: 'session', kind: 'allow_session', name: 'Trust all tools for this session' },
    ] }} onRespond={onRespond} />);
    for (const [name, id] of [['Deny', 'deny'], ['Allow once', 'once'], ['Always allow this tool in this chat', 'tool'], ['Trust all tools for this session', 'session']]) {
      fireEvent.click(screen.getByRole('button', { name }));
      expect(onRespond).toHaveBeenLastCalledWith(id);
    }
    onRespond.mockClear();
    fireEvent.keyDown(document, { key: 'Enter', metaKey: true });
    fireEvent.keyDown(document, { key: 'Enter', metaKey: true, shiftKey: true });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onRespond).not.toHaveBeenCalled();
  });

  it('does not allow tool trust when no stable tool identity is available', () => {
    const onRespond = vi.fn();
    render(<PermissionBanner permission={{ requestId: 4, title: 'Run command', options: [
      { optionId: 'tool', kind: 'allow_always', name: 'Always allow this tool', disabled: true },
    ] }} onRespond={onRespond} />);
    expect((screen.getByRole('button', { name: /^Always allow this tool/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Always allow this tool in this chat' }));
    expect(onRespond).not.toHaveBeenCalled();
  });
  it('names the answers of Michi\'s own prompts (Pi\'s follow-up approval), and keeps a runtime\'s by kind', () => {
    const onRespond = vi.fn();
    const { unmount } = render(<PermissionBanner permission={{ requestId: 5, title: 'Send a message to "Worker"?', source: 'michi_policy', options: [
      { optionId: 'reject_once', kind: 'reject_once', name: "Don't send" },
      { optionId: 'allow_once', kind: 'allow_once', name: 'Send' },
      { optionId: 'allow_always', kind: 'allow_always', name: 'Send, and stop asking for this conversation' },
    ] }} onRespond={onRespond} />);
    expect(labels()).toEqual(['Send', "Don't send", 'Send, and stop asking for this conversation']);
    fireEvent.click(screen.getByRole('button', { name: 'Send, and stop asking for this conversation' }));
    expect(onRespond).toHaveBeenLastCalledWith('allow_always');
    unmount();

    // Michi's ordinary tool approval: a name that is only the kind's label in other case reads as the label.
    const ordinary = render(<PermissionBanner permission={{ requestId: 6, title: 'shell', source: 'michi_policy', options: [
      { optionId: 'reject_once', kind: 'reject_once', name: 'Deny' },
      { optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' },
    ] }} onRespond={vi.fn()} />);
    expect(labels()).toEqual(['Allow once', 'Deny']);
    ordinary.unmount();

    // A runtime's own names stay by kind.
    render(<PermissionBanner permission={{ requestId: 7, title: 'Approve bash?', source: 'codex_approval', options: [
      { optionId: 'no', kind: 'reject_once', name: 'No, and tell Codex what to do differently' },
      { optionId: 'yes', kind: 'allow_once', name: 'Yes' },
    ] }} onRespond={vi.fn()} />);
    expect(labels()).toEqual(['Allow once', 'Deny']);
  });

  it('keeps the phone\'s order and words: the declines, then the allows, all alike', () => {
    layout.phone = true;
    render(<PermissionBanner permission={{ requestId: 8, title: 'shell', options: [
      { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
      { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
      { optionId: 'tool', kind: 'allow_always', name: 'Always allow this tool' },
    ] }} onRespond={vi.fn()} />);
    expect(labels()).toEqual(['Deny', 'Allow once', 'Always allow this tool']);
    expect(screen.getAllByRole('button').every((button) => button.classList.contains('t-permission-choice') && !button.className.includes('ui-btn--primary'))).toBe(true);
  });

  it('renders Codex approval source', () => {
    render(
      <PermissionBanner
        permission={{
          requestId: 1,
          title: 'Approve bash?',
          options: [{ optionId: 'allow_once', name: 'Allow', kind: 'allow_once' }],
          source: 'codex_approval',
        }}
        onRespond={vi.fn()}
      />,
    );
    expect(screen.getByTestId('permission-source').textContent).toBe('Codex approval');
  });
});
