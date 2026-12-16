import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Vitest stubs CSS imports (css: false), so the stylesheets are read from disk.
const src = join(dirname(fileURLToPath(import.meta.url)), '../..');
const sheets = readdirSync(src, { recursive: true })
  .filter((path) => path.endsWith('.css'))
  .map((path) => ({ path, text: readFileSync(join(src, path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '') }));

/** Every declaration of `name` in every stylesheet, with the selector it sits under. */
function declarations(name) {
  return sheets.flatMap(({ path, text }) => [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selector, body]) =>
    [...body.matchAll(new RegExp(`(?<![-\\w])${name}:\\s*([^;]+);`, 'g'))].map(([, value]) => ({
      where: `${path} ${selector.replace(/\s+/g, ' ').trim()}`,
      value: value.trim(),
    }))));
}
const OVERLAY = /^color-mix\(in srgb, var\(--term-fg\) (\d+(?:\.\d+)?)%, transparent\)$/;
const percent = (value) => Number(OVERLAY.exec(value)?.[1]);

// The current row's fill is the only thing that marks it: its title keeps the
// other rows' colour. A solid surface token (--term-alt) sits one step from the
// sidebar in the dark palettes, 1.03:1 on Black, under the 6% hover overlay. A
// foreground overlay keeps the same step over any palette and over the glass.
describe('the sidebar current-row fill', () => {
  const fills = declarations('--sb-card-fill');
  const hovers = declarations('--sb-card-hover');

  it('is a foreground overlay wherever it is set', () => {
    expect(fills.length).toBeGreaterThan(0);
    for (const { where, value } of [...fills, ...hovers]) expect(value, where).toMatch(OVERLAY);
  });

  it('is stronger than the hover overlay in every scope that sets both', () => {
    const scopes = new Map();
    for (const [kind, list] of [['fill', fills], ['hover', hovers]]) {
      for (const { where, value } of list) scopes.set(where, { ...scopes.get(where), [kind]: percent(value) });
    }
    const paired = [...scopes].filter(([, each]) => each.fill !== undefined && each.hover !== undefined);
    expect(paired.length).toBeGreaterThanOrEqual(2);
    for (const [where, { fill, hover }] of paired) expect(fill, where).toBeGreaterThan(hover);
  });
});
