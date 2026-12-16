import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Radio } from './controls';

describe('Settings Radio', () => {
  it('uses independently named native radio groups and exposes descriptive options', () => {
    const changed = vi.fn();
    render(<><Radio label="Notification level" value="all" onChange={changed} opts={[
      { value: 'all', label: 'All', description: 'Every completion.' }, { value: 'off', label: 'Off', description: 'No notifications.' },
    ]} /><Radio label="Density" value="compact" onChange={() => {}} opts={['compact', 'airy']} /></>);
    const group = screen.getByRole('radiogroup', { name: 'Notification level' });
    const all = within(group).getByRole('radio', { name: 'All' }) as HTMLInputElement;
    const off = within(group).getByRole('radio', { name: 'Off' }) as HTMLInputElement;
    expect(all.type).toBe('radio');
    expect(all.checked).toBe(true);
    expect(off.checked).toBe(false);
    expect(off.getAttribute('aria-describedby')).toBeTruthy();
    expect(all.name).toBe(off.name);
    expect(all.name).not.toBe((screen.getByRole('radio', { name: 'compact' }) as HTMLInputElement).name);
    off.focus();
    expect(document.activeElement).toBe(off);
    fireEvent.click(off);
    expect(changed).toHaveBeenCalledWith('off');
  });

  it('draws an option’s figure in its row, opens the chosen option’s detail under it, and keeps one that cannot run in place', () => {
    const changed = vi.fn();
    const opts = [
      { value: 'low', label: 'Low', description: 'Reads.', figure: <svg data-testid="figure-low" />, detail: <p>Low detail</p> },
      { value: 'mid', label: 'Mid', description: 'Needs Git.', unavailable: true, disabled: true, detail: <p>Mid detail</p> },
      { value: 'high', label: 'High', description: 'Writes.', unavailable: true, detail: <p>High detail</p> },
    ];
    const { rerender } = render(<><h2 id="tiers">Tiers</h2><Radio labelledBy="tiers" className="ladder" value="low" onChange={changed} opts={opts} /></>);
    const group = screen.getByRole('radiogroup', { name: 'Tiers' });
    expect(group.className).toBe('settings-radio ladder');
    const row = (name: string) => within(group).getByRole('radio', { name }).closest('label')!;
    expect(row('Low').contains(screen.getByTestId('figure-low'))).toBe(true);
    // Only the chosen option's detail shows, right after its row and outside its label.
    expect(screen.getByText('Low detail').parentElement).toBe(row('Low').nextElementSibling);
    expect(screen.queryByText('Mid detail')).toBeNull();
    expect([row('Low'), row('Mid'), row('High')].map((label) => label.hasAttribute('data-unavailable'))).toEqual([false, true, true]);
    expect((within(group).getByRole('radio', { name: 'Mid' }) as HTMLInputElement).disabled).toBe(true);
    // Unavailable alone leaves it selectable.
    fireEvent.click(within(group).getByRole('radio', { name: 'High' }));
    expect(changed).toHaveBeenCalledWith('high');
    rerender(<><h2 id="tiers">Tiers</h2><Radio labelledBy="tiers" value="high" onChange={changed} opts={opts} /></>);
    expect(screen.queryByText('Low detail')).toBeNull();
    expect(screen.getByText('High detail').parentElement).toBe(row('High').nextElementSibling);
  });
});
