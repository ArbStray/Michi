import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MichiPageBlock } from 'michi-shared';
import type { ChatMessage } from '../../state/chatTypes';
import { ChatBlocksHostContext } from './ChatBlocksView';
import { MessageBlock } from './MessageBlock';

afterEach(cleanup);

const FORM = { type: 'form', id: 'cb-form', title: 'Trip details', prompt: 'Plan the trip', fields: [
  { key: 'city', label: 'City', type: 'select', options: ['Kyoto', 'Osaka'] },
  { key: 'nights', label: 'Nights', type: 'number', min: 1, max: 9, unit: 'nights' },
] };
const SENT = 'Plan the trip\n\n{"city":"Kyoto","nights":3}';
const ANSWER = { messageId: 'a-1', blockId: 'cb-form', title: 'Trip details' };

function renderMessage(m: Partial<ChatMessage>, props: Partial<React.ComponentProps<typeof MessageBlock>> = {}, block: unknown = FORM) {
  const answers = new Map(block ? [['u-2', block as MichiPageBlock]] : []);
  return render(
    <ChatBlocksHostContext.Provider value={{ nodeId: 'n', followUps: { replies: new Map(), answers, streaming: false } }}>
      <MessageBlock
        m={{ id: 'u-2', role: 'user', text: SENT, toolCalls: [], streaming: false, ...m } as ChatMessage}
        index={0}
        isDark={false}
        copyText={() => ''}
        showThoughts={false}
        density="comfortable"
        {...props}
      />
    </ChatBlocksHostContext.Provider>,
  );
}

describe('MessageBlock: an answer to a reply\'s block', () => {
  it('is the answer in brief under what was asked, and opens to every field', () => {
    const { container } = renderMessage({ blockAnswer: ANSWER });
    const bubble = container.querySelector<HTMLElement>('.terminal-message-user')!;
    const head = within(bubble).getByRole('button', { expanded: false });
    expect(head.textContent).toBe('Trip detailsKyoto · 3 nights');
    expect(bubble.textContent).not.toContain('{');
    fireEvent.click(head);
    expect(head.getAttribute('aria-expanded')).toBe('true');
    expect([...bubble.querySelectorAll('.t-cb-kv__row')].map((row) => row.textContent)).toEqual(['CityKyoto', 'Nights3 nights']);
    // Nothing to change it with where the message cannot be edited.
    expect(within(bubble).queryByRole('button', { name: 'Edit' })).toBeNull();
  });

  it('is changed on its card, starting from what was sent, and resent as that card sends it', () => {
    const onEdit = vi.fn();
    const first = renderMessage({ blockAnswer: ANSWER }, { onEdit });
    const bubble = within(first.container.querySelector<HTMLElement>('.terminal-message-user')!);
    fireEvent.click(bubble.getByRole('button', { expanded: false }));
    fireEvent.click(bubble.getByRole('button', { name: 'Edit' }));
    expect(onEdit).toHaveBeenCalledTimes(1);
    first.unmount();

    const onEditSave = vi.fn();
    const onEditCancel = vi.fn();
    renderMessage({ blockAnswer: ANSWER }, { editing: true, onEditSave, onEditCancel });
    const card = within(screen.getByRole('group', { name: 'Trip details' }));
    expect(card.getByRole<HTMLInputElement>('radio', { name: 'Kyoto' }).checked).toBe(true);
    expect(card.getByText('Replaces this message and everything after it')).toBeTruthy();
    // Unchanged, there is nothing to send.
    fireEvent.click(card.getByRole('button', { name: 'Send' }));
    expect(onEditSave).not.toHaveBeenCalled();
    expect(onEditCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(card.getByRole('radio', { name: 'Osaka' }));
    fireEvent.click(card.getByRole('button', { name: 'Send' }));
    expect(onEditSave).toHaveBeenCalledExactlyOnceWith('Plan the trip\n\n{"city":"Osaka","nights":3}');
    fireEvent.click(card.getByRole('button', { name: 'Cancel' }));
    expect(onEditCancel).toHaveBeenCalledTimes(2);
  });

  it('holds a changed answer back while a turn runs', () => {
    const onEditSave = vi.fn();
    renderMessage({ blockAnswer: ANSWER }, { editing: true, turnRunning: true, onEditSave });
    expect(screen.getByText('Wait for the current reply to finish')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send' }).disabled).toBe(true);
  });

  it('shows the words as sent, under what was asked, where the reply is not here or they were rewritten', () => {
    for (const [text, block] of [[SENT, null], ['Kyoto, three nights', FORM]] as const) {
      const { container, unmount } = renderMessage({ text, blockAnswer: ANSWER }, {}, block);
      const bubble = container.querySelector('.terminal-message-user')!;
      expect(bubble.textContent).toContain('Trip details');
      expect(bubble.textContent).toContain(text.slice(0, 5));
      expect(container.querySelector('.t-cb-answer')).toBeNull();
      unmount();
    }
  });

  it('leaves an ordinary message a bubble', () => {
    const { container } = renderMessage({});
    expect(container.querySelector('.terminal-message-user')).toBeTruthy();
    expect(container.querySelector('.t-cb-answer')).toBeNull();
  });
});
