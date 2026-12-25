import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PaneComposerActions, composerGlyph } from './PaneComposerActions';
import { FollowUpRow } from '../FollowUpRow';

import { kbd } from '../../lib/platform';

function renderActions(
  overrides: Partial<React.ComponentProps<typeof PaneComposerActions>> = {},
) {
  const props: React.ComponentProps<typeof PaneComposerActions> = {
    draftHasText: false,
    sendMode: 'send',
    streaming: false,
    sendDisabled: false,
    onBranch: vi.fn(),
    onSend: vi.fn(),
    onStop: vi.fn(),
    ...overrides,
  };
  render(<PaneComposerActions {...props} />);
  return props;
}

describe('PaneComposerActions', () => {
  it('holds Send for an attachment the model can’t read: focusable, aria-disabled, the reason in its tip (UX-RV-02)', async () => {
    const props = renderActions({ draftHasText: true, sendBlockedReason: 'Remove the image or switch model' });
    const send = screen.getByRole('button', { name: /^Send\. Remove the image or switch model/ });
    expect(send.getAttribute('aria-disabled')).toBe('true');
    expect((send as HTMLButtonElement).disabled, 'not the native disabled, which hides the reason').toBe(false);
    fireEvent.click(send);
    expect(props.onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Tab' });
    fireEvent.focus(send);
    expect((await screen.findByRole('tooltip')).textContent).toBe('Remove the image or switch model');
  });

  it('Stop is not held by an attachment block', () => {
    const props = renderActions({ sendMode: 'stop', streaming: true, sendBlockedReason: 'Remove the image or switch model' });
    const stop = screen.getByRole('button', { name: 'Stop stream' });
    expect(stop.hasAttribute('aria-disabled')).toBe(false);
    fireEvent.click(stop);
    expect(props.onStop).toHaveBeenCalledOnce();
  });

  it('steers from the toolbar and advertises the keyboard shortcut', () => {
    const onSteer = vi.fn();
    renderActions({ steer: { busy: false, onSteer } });
    const button = screen.getByRole('button', { name: 'Steer' });
    expect(button.getAttribute('aria-keyshortcuts')).toBe('Alt+Enter');
    expect(button.textContent).toContain(kbd('alt', 'enter'));
    fireEvent.click(button);
    expect(onSteer).toHaveBeenCalledOnce();
  });

  it('ignores repeat clicks while steering', () => {
    const onSteer = vi.fn();
    renderActions({ steer: { busy: true, onSteer } });
    const button = screen.getByRole('button', { name: 'Steering…' });
    expect(button.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(button);
    expect(onSteer).not.toHaveBeenCalled();
  });

  it('omits Branch in surfaces that cannot create branches', () => {
    renderActions({ draftHasText: true, allowBranch: false });
    expect(screen.queryByRole('button', { name: /^Branch \(/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Send (Enter)' })).toBeTruthy();
  });

  it('is Send with nothing typed and no reply streaming: it holds no retry, resume or check', () => {
    // A failed turn's action is its failure line's (MessageBlock ErrorTail); the plate only sends or stops.
    const props = renderActions({ sendDisabled: true });
    const plate = screen.getByRole('button', { name: 'Send (Enter)' }) as HTMLButtonElement;
    expect(plate.disabled).toBe(true);
    expect(plate.querySelector('[data-glyph]')?.getAttribute('data-glyph')).toBe('send');
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(plate);
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('says what else Stop ends, in its label and tooltip', () => {
    const { onStop } = renderActions({ sendMode: 'stop', streaming: true, stopHint: 'Also stops the running workflow.' });
    const button = screen.getByRole('button', { name: 'Stop stream. Also stops the running workflow.' });
    expect(button.getAttribute('title')).toBe('Also stops the running workflow.');
    fireEvent.click(button);
    expect(onStop).toHaveBeenCalledOnce();
  });

  it('keeps the plain Stop label without a hint', () => {
    renderActions({ sendMode: 'stop', streaming: true });
    const button = screen.getByRole('button', { name: 'Stop stream' });
    expect(button.getAttribute('title')).toBeNull();
    // Stop wears the Stop pair, which is running's where the accent is the ink (White, Black).
    expect(button.classList.contains('is-stop')).toBe(true);
  });

  it('shares the icon with follow-up branches', () => {
    renderActions({ draftHasText: true });
    render(
      <FollowUpRow index={0} question="Another approach?" onContinue={vi.fn()} onBranch={vi.fn()} />,
    );

    const composerIcon = screen.getByRole('button', { name: /^Branch \(/ }).querySelector('svg')!;
    const followUpIcon = screen.getByRole('button', { name: /^Branch follow-up/ }).querySelector('svg')!;
    for (const icon of [composerIcon, followUpIcon]) {
      expect(icon.getAttribute('aria-hidden')).toBe('true');
    }
    expect(composerIcon.innerHTML).toBe(followUpIcon.innerHTML);
  });

  it('names one glyph per send state, so only a change of state swaps it', () => {
    expect(composerGlyph('send', false)).toBe('send');
    expect(composerGlyph('send', true)).toBe('send-next');
    expect(composerGlyph('stop', true)).toBe('stop');
  });

  it('cross-fades the glyph on Send → Stop inside the same button, and not on mount', async () => {
    const base: React.ComponentProps<typeof PaneComposerActions> = {
      draftHasText: true, sendMode: 'send', streaming: false, sendDisabled: false,
      onBranch: vi.fn(), onSend: vi.fn(), onStop: vi.fn(),
    };
    const glyphs = (button: HTMLElement) => Array.from(button.querySelectorAll<HTMLElement>('[data-glyph]'));
    const { rerender } = render(<PaneComposerActions {...base} />);
    const button = screen.getByRole('button', { name: 'Send (Enter)' });
    // Mounting shows the glyph as it is: no entrance from half size.
    expect(glyphs(button).map((g) => g.dataset.glyph)).toEqual(['send']);
    expect(glyphs(button)[0].style.opacity).not.toBe('0');

    rerender(<PaneComposerActions {...base} draftHasText={false} sendMode="stop" streaming />);
    const stop = screen.getByRole('button', { name: 'Stop stream' });
    expect(stop).toBe(button);
    expect(glyphs(stop).map((g) => g.dataset.glyph)).toContain('stop');
    await waitFor(() => expect(glyphs(stop).map((g) => g.dataset.glyph)).toEqual(['stop']));
    for (const glyph of glyphs(stop)) expect(glyph.getAttribute('aria-hidden')).toBe('true');

    // Typing during the reply turns Stop into Send next (dashed shaft).
    rerender(<PaneComposerActions {...base} sendMode="send" streaming />);
    await waitFor(() => expect(glyphs(button).map((g) => g.dataset.glyph)).toEqual(['send-next']));
    expect(button.querySelector('path[stroke-dasharray]')).toBeTruthy();
  });
});


it('returns Steer focus to this pane composer', () => {
  render(<div className="terminal-pane"><div className="terminal-composer">
    <div role="textbox" contentEditable />
    <PaneComposerActions draftHasText={false} sendMode="send" streaming sendDisabled={false}
      onBranch={() => {}} onSend={() => {}} onStop={() => {}} steer={{ busy: false, onSteer: () => {} }} />
  </div></div>);
  const button = screen.getByRole('button', { name: 'Steer' });
  button.focus(); fireEvent.click(button);
  expect(document.activeElement).toBe(screen.getByRole('textbox'));
});
