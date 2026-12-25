import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Owner 2026-12-23 (mock michi-home, items 4 and 5): on the desktop Today's
// head is a small heading, a group has no frame and no line between its rows,
// and a row's icon has no tile; the phone layout draws all three as before.
// jsdom applies no stylesheet, so this reads the sheet; CompanionToday.test.tsx
// holds the head's words.
const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, 'companion.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const PHONE = '@media (max-width: 700px), (pointer: coarse) and (max-height: 500px)';

/** Every innermost rule of the sheet, with the at-rule it sits in. */
function rules(text) {
  const found = [];
  const stack = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '{') { stack.push({ head: text.slice(start, i).trim(), at: i }); start = i + 1; }
    else if (text[i] === '}') {
      const open = stack.pop();
      const body = text.slice(open.at + 1, i);
      if (!body.includes('{')) found.push({ selector: open.head.replace(/\s+/g, ' '), body: body.replace(/\s+/g, ' ').trim(), media: stack.map((s) => s.head).join(' ') });
      start = i + 1;
    } else if (text[i] === ';' && stack.length === 0) start = i + 1;
  }
  return found;
}
const all = rules(css);
const desktop = all.filter((rule) => rule.media === '');
const phone = all.filter((rule) => rule.media === PHONE);
const only = (list, selector) => {
  const hits = list.filter((rule) => rule.selector === selector);
  expect(hits, selector).toHaveLength(1);
  return hits[0].body;
};
const sets = (property) => new RegExp(`(?<![-\\w])${property}\\s*:`);
const parts = (rule) => rule.selector.split(/,(?![^(]*\))/).map((part) => part.trim());
/** A hairline between rows: an absolutely placed 1px pseudo-element of a group's rows. */
const isDivider = (rule) => /::(after|before)/.test(rule.selector) && rule.body.includes('height: 1px;')
  && /companion-(group|fold__body|members)/.test(rule.selector);

describe('Today’s head on the desktop', () => {
  it('leaves its size, weight, colour and tracking to .t-small-heading, and keeps the count in tabular figures', () => {
    const head = only(desktop, '.companion-today__head');
    for (const property of ['font-size', 'font-weight', 'color', 'letter-spacing', 'display']) expect(head).not.toMatch(sets(property));
    expect(only(desktop, '.companion-today__count')).toBe('font-variant-numeric: tabular-nums;');
  });

  it('gives the phone its large count back', () => {
    expect(only(phone, '.companion-today__head')).toBe('display: flex; align-items: baseline; gap: 8px; font-size: var(--fs-2xl); font-weight: 500; letter-spacing: var(--ls-tight);');
    expect(only(phone, '.companion-today__count')).toBe('font-size: var(--fs-4xl); font-weight: 600; line-height: 1;');
  });
});

describe('a group of Today’s rows', () => {
  it('has no frame and no line between its rows on the desktop', () => {
    expect(desktop.filter((rule) => parts(rule).includes('.companion-group') && sets('border').test(rule.body))).toEqual([]);
    expect(desktop.filter(isDivider).map((rule) => rule.selector)).toEqual([]);
  });

  it('keeps its frame and its hairlines on the phone', () => {
    expect(only(phone, '.companion-group')).toBe('border: 1px solid color-mix(in srgb, var(--term-line) 70%, transparent);');
    const dividers = phone.filter(isDivider).flatMap(parts);
    expect(dividers).toEqual([
      '.companion-group > :is(.companion-row, .companion-fold, .companion-reminder, .companion-reminder-add) + :is(.companion-row, .companion-fold, .companion-reminder, .companion-reminder-add)::after',
      '.companion-fold__body > :is(.companion-line, .companion-moved, .companion-row)::after',
      '.companion-members > .companion-line::after',
      '.companion-members::before',
    ]);
    expect(only(phone, '.companion-members > .companion-line:first-child::after')).toBe('content: none;');
  });
});

describe('a row’s icon', () => {
  it('has no tile on the desktop: the glyph alone, muted for every source, in its 32px box', () => {
    const icon = only(desktop, '.companion-row__icon');
    expect(icon).toContain('width: 32px; height: 32px;');
    expect(icon).toContain('color: var(--term-muted);');
    expect(icon).not.toMatch(sets('background'));
    // No source and no severity colours it.
    expect(desktop.filter((rule) => rule.selector.includes('.companion-row__icon') && rule.selector !== '.companion-row__icon' && rule.selector !== '.companion-row__icon > svg')).toEqual([]);
  });

  it('marks an item that interrupts in amber on its time instead, unless a check marks the row', () => {
    expect(only(desktop, ".companion-row[data-now] .companion-row__age:is(:not([data-check]), [data-check='same']) > .companion-check__meta")).toBe('color: var(--term-waiting-text);');
  });

  it('keeps the phone’s tiles and its amber tile, with the time as it was', () => {
    expect(only(phone, '.companion-row__icon')).toBe('background: var(--term-alt); color: var(--term-mid);');
    expect(only(phone, ".companion-row__icon[data-source='michi']")).toBe('background: var(--term-accent-f); color: var(--term-accent);');
    expect(only(phone, ".companion-row__icon[data-source='cr']")).toBe('background: var(--term-mauve-f); color: var(--term-mauve);');
    expect(only(phone, '.companion-row[data-now] .companion-row__icon')).toBe('background: var(--term-waiting-f); color: var(--term-waiting-text);');
    // The time's own colour (.companion-check__meta), not the amber.
    expect(only(desktop, '.companion-check__meta')).toContain('color: var(--term-faint);');
    expect(only(phone, ".companion-row[data-now] .companion-row__age:is(:not([data-check]), [data-check='same']) > .companion-check__meta")).toBe('color: var(--term-faint);');
  });
});

describe('the icons of Today’s folds and lines', () => {
  it('are the glyph alone on the desktop, muted, and keep their tiles on the phone', () => {
    for (const selector of ['.companion-fold__icon', '.companion-line__icon']) {
      const body = only(desktop, selector);
      expect(body, selector).not.toMatch(sets('background'));
      expect(body, selector).toContain('color: var(--term-muted);');
      expect(only(phone, selector), selector).toBe('background: var(--term-alt); color: var(--term-mid);');
    }
    // No desktop rule gives any of them a tile, by source or for the reminder row.
    expect(desktop.filter((rule) => /companion-(fold|line)__icon/.test(rule.selector) && sets('background').test(rule.body))).toEqual([]);
    expect(only(phone, '.companion-reminder-add > .companion-fold__icon')).toBe('background: var(--term-accent-f); color: var(--term-accent);');
    expect(only(phone, ".companion-line__icon[data-source='michi']")).toBe('background: var(--term-accent-f); color: var(--term-accent);');
    expect(only(phone, ".companion-line__icon[data-source='cr']")).toBe('background: var(--term-mauve-f); color: var(--term-mauve);');
  });
});
