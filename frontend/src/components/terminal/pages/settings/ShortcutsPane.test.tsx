import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { resetCompanionStoreForTests } from '../../../../state/companion/companionStore';
import { companionSnapshot } from '../../../../test/companionFixtures';
import { PrefsProvider } from '../../../../state/prefs';
import { dictationShortcutConflict, shortcutGroups, ShortcutsPane } from './ShortcutsPane';

afterEach(() => resetCompanionStoreForTests());

function nameAgent(displayName: string) {
  const snapshot = companionSnapshot();
  resetCompanionStoreForTests({ snapshot: { ...snapshot, settings: { ...snapshot.settings, displayName } } });
}

const keysOf = (label: string) => screen.getByText(label).closest('.settings-shortcut-row')!.querySelector('.settings-shortcut-row__keys')!.getAttribute('aria-label');

describe('Settings › Keyboard shortcuts', () => {
  it('lists ⌘J and ⇧⌘J by the agent’s name, and follows a rename', () => {
    render(<ShortcutsPane />);
    // Before a snapshot the agent has its default name.
    expect(keysOf('Open Michi')).toMatch(/^(⌘J|Ctrl\+J)$/);
    expect(keysOf('Michi: Today')).toMatch(/^(⇧⌘J|Ctrl\+Shift\+J)$/);
    act(() => nameAgent('Robin'));
    expect(screen.getByText('Open Robin')).toBeTruthy();
    expect(screen.getByText('Robin: Today')).toBeTruthy();
  });

  it('keeps slash commands, which are typed rather than pressed, in a group of their own', () => {
    render(<ShortcutsPane />);
    expect(screen.getByText('Fan out into branches').closest('.settings-section')!.querySelector('.settings-section__title')!.textContent).toBe('Slash commands');
    expect(keysOf('Close palette')).toBe('Esc');
  });

  it('says what Enter and Shift+Enter do in the composer’s blocks', () => {
    render(<ShortcutsPane />);
    expect(keysOf('Send message')).toMatch(/^(↵|Enter)$/);
    expect(keysOf('New line; continues a list, quote or code block')).toMatch(/^(⇧↵|Shift\+Enter)$/);
    expect(keysOf('New line in a code block')).toMatch(/^(↵|Enter)$/);
  });
});


describe('Dictate settings', () => {
  it.each([
    ['Meta+KeyK', 'Open command palette'], ['Ctrl+Shift+KeyH', 'Home'], ['Alt+Enter', 'Steer'],
    ['Ctrl+Tab', 'Cycle'], ['Ctrl+Space', 'input sources'], ['Ctrl+Alt+Space', 'input sources'],
    ['Enter', 'Send message'], ['Escape', 'reserved'], ['Tab', 'reserved'], ['Space', 'reserved'],
    ['KeyV', 'modifier'], ['Digit8', 'modifier'],
  ])('explains why %s is unavailable', (key, reason) => {
    expect(dictationShortcutConflict(key, shortcutGroups('Michi'))).toContain(reason);
  });

  it('records chords or a modifier alone, rejects conflicts, cancels and resets both preferences', () => {
    render(<PrefsProvider><ShortcutsPane /></PrefsProvider>);
    const recorder = () => screen.getByRole('button', { name: /Record dictation shortcut/ });
    const reset = screen.getByRole('button', { name: 'Reset' }) as HTMLButtonElement;
    expect(reset.disabled).toBe(true);
    fireEvent.click(recorder());
    fireEvent.keyDown(screen.getByRole('button', { name: 'Press keys…' }), { code: 'KeyK', metaKey: true });
    expect(screen.getByRole('alert').textContent).toContain('Open command palette');
    expect(reset.disabled).toBe(true);
    fireEvent.click(recorder());
    fireEvent.keyDown(screen.getByText('Press keys…'), { code: 'Escape' });
    expect(recorder().textContent).toContain('Right');
    fireEvent.click(recorder());
    fireEvent.keyDown(screen.getByText('Press keys…'), { code: 'Period', metaKey: true, shiftKey: true });
    expect(recorder().textContent).toContain('.');
    fireEvent.click(recorder());
    fireEvent.keyDown(screen.getByText('Press keys…'), { code: 'AltLeft', altKey: true });
    fireEvent.keyUp(screen.getByText('Press keys…'), { code: 'AltLeft' });
    expect(recorder().textContent).toContain('Left');
    fireEvent.click(screen.getByRole('radio', { name: 'Toggle' }));
    expect((screen.getByRole('radio', { name: 'Toggle' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(reset);
    expect(reset.disabled).toBe(true);
    expect(recorder().textContent).toContain('Right');
    expect((screen.getByRole('radio', { name: 'Hold' }) as HTMLInputElement).checked).toBe(true);
  });
});
