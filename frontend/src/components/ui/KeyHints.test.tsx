import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { KeyHints } from './KeyHints';

describe('KeyHints', () => {
  it('draws each key in its own cap, followed by its verb', () => {
    const { container } = render(<KeyHints aria-hidden className="palette-hints" hints={[[['↑', '↓'], 'move'], [['↵'], 'open'], [['esc'], 'close']]} />);
    const row = container.firstElementChild!;
    expect(row.className).toBe('ui-key-hints palette-hints');
    expect(row.getAttribute('aria-hidden')).toBe('true');
    expect([...row.children].map((hint) => hint.textContent)).toEqual(['↑↓move', '↵open', 'escclose']);
    expect([...row.querySelectorAll('kbd')].map((key) => key.textContent)).toEqual(['↑', '↓', '↵', 'esc']);
    // Its look is the class's, so the phone rule can hide it without !important.
    expect(row.getAttribute('style')).toBeNull();
  });
});
