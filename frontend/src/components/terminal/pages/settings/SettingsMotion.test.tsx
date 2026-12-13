import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import { SPINNER_DELAY_MS } from '../../../../motion/tokens';
import { ChoiceRows, SettingsWait, useChoiceEntrance } from './SettingsMotion';

it('keeps the wait slot empty for short requests and restarts its delay for the next request', () => {
  vi.useFakeTimers();
  try {
    const view = render(<SettingsWait busy={false} label="Saving…" />);
    const slot = view.container.firstElementChild;
    view.rerender(<SettingsWait busy label="Saving…" />);
    act(() => { vi.advanceTimersByTime(SPINNER_DELAY_MS - 1); });
    expect(screen.queryByRole('status')).toBeNull();
    view.rerender(<SettingsWait busy={false} label="Saving…" />);
    view.rerender(<SettingsWait busy label="Saving…" />);
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.queryByRole('status')).toBeNull();
    act(() => { vi.advanceTimersByTime(SPINNER_DELAY_MS - 1); });
    expect(screen.getByRole('status').textContent).toBe('Saving…');
    view.rerender(<SettingsWait busy={false} label="Saving…" />);
    expect(view.container.firstElementChild).toBe(slot);
    expect(slot?.textContent).toBe('');
  } finally { vi.useRealTimers(); }
});

function Choices() {
  const [open, setOpen] = useState(false);
  const choice = useChoiceEntrance();
  return <><button onClick={() => { choice.mark(); setOpen(!open); }}>Custom</button>
    <ChoiceRows pointer={choice.pointer}>{open && <label>Runtime</label>}</ChoiceRows></>;
}

it.each(['keyboard', 'pointer'])('only grows the new rows for a pointer choice (%s)', input => {
  render(<Choices />);
  const trigger = screen.getByRole('button');
  if (input === 'keyboard') fireEvent.keyDown(trigger, { key: 'Enter' });
  else fireEvent.pointerDown(trigger);
  fireEvent.click(trigger);
  const row = screen.getByText('Runtime').parentElement!;
  if (input === 'keyboard') expect(row.style.height).not.toBe('0px');
  else expect(row.style.height).toBe('0px');
  fireEvent.click(trigger);
  expect(screen.queryByText('Runtime')).toBeNull();
});
