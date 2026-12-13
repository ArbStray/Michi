import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'Menu.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const PHONE = '@media (max-width: 700px), (pointer: coarse) and (max-height: 500px)';

it('hides the key-hint row in the phone layout with one rule, for every list that ends with it', () => {
  const phone = css.slice(css.indexOf(PHONE));
  expect(phone).toMatch(/\.ui-key-hints\s*\{\s*display:\s*none;\s*\}/);
  // No list hides its own row, and none needs !important to do it.
  expect(css).not.toMatch(/\.palette-hints\s*\{[^}]*display/);
  // The base rule comes first, so the phone rule wins at equal weight.
  expect(css.indexOf('.ui-key-hints {')).toBeGreaterThan(-1);
  expect(css.indexOf('.ui-key-hints {')).toBeLessThan(css.indexOf(PHONE));
});
