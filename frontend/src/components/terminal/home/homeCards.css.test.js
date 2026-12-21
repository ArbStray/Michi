import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'homeCards.css'), 'utf8');

it('keeps recent workspace names muted and colours only the status marks', () => {
  expect(css).toMatch(/\.home-card--recent\[data-tone='accent'\] \.home-card__kind\s*\{\s*color: var\(--term-muted\);/);
  expect(css).toMatch(/\.home-card__spinner\s*\{[^}]*color: var\(--term-run\);/);
  expect(css).toMatch(/\.home-card__dot\s*\{[^}]*background: var\(--term-waiting\);/);
  expect(css).toMatch(/\.home-card__done\s*\{[^}]*color: var\(--term-faint\);/);
  expect(css).toMatch(/\.home-card\[data-tone='accent'\] \.home-card__kind\s*\{\s*color: var\(--term-accent-text\);/);
});
