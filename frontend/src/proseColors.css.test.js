import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// @tailwindcss/typography declares its slate colours on every .prose element
// in a later layer than base, so Michi's prose colours sit outside any layer
// and name every colour the plugin reads; fenced code draws its own block, so
// pre-code and pre-bg are left to it (index.css .michi-code-pre).
const root = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(root, 'index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const pluginSource = readFileSync(createRequire(import.meta.url).resolve('@tailwindcss/typography/src/styles.js'), 'utf8');
const pluginColours = [...new Set([...pluginSource.matchAll(/'--tw-prose-([a-z-]+)'/g)].map(([, name]) => name))]
  .filter((name) => !name.startsWith('invert-') && !name.startsWith('pre-'));

const ruleAt = (selector, declaration) => {
  const re = new RegExp(`(?:^|[}\\s])${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^{}]*)\\}`, 'g');
  for (const match of css.matchAll(re)) {
    if (declaration && !match[1].includes(declaration)) continue;
    const before = css.slice(0, match.index);
    return { body: match[1], depth: (before.match(/\{/g) ?? []).length - (before.match(/\}/g) ?? []).length };
  }
  return undefined;
};

it('sets the prose colours outside any layer, so the plugin’s own .prose colours do not win', () => {
  expect(ruleAt('.prose', '--tw-prose-body')?.depth).toBe(0);
});

it('names every colour the typography plugin reads', () => {
  const body = ruleAt('.prose', '--tw-prose-body')?.body ?? '';
  expect(pluginColours.length).toBeGreaterThan(10);
  expect(pluginColours.filter((name) => !new RegExp(`--tw-prose-${name}\\s*:`).test(body))).toEqual([]);
});

it('draws prose headings at 600 and keeps bold inside them at the heading’s weight', () => {
  expect(ruleAt(':where(.prose) :is(h1, h2)')?.body).toMatch(/font-weight:\s*600/);
  expect(ruleAt(':where(.prose) :is(h1, h2, h3, h4) :is(strong, b)')?.body).toMatch(/font-weight:\s*inherit/);
});
