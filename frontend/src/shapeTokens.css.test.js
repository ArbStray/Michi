import { expect, it } from 'vitest';
import { STROKE_PX } from './components/terminal/icons';
import { cssSource, readSource, SRC } from './designScans.shared.js';

// Vitest stubs CSS imports (css: false), so the stylesheets are read from disk.
const sheet = (name) => cssSource(name, readSource(`${SRC}/${name}`));
const index = sheet('index.css');
const PHONE = '@media (max-width: 700px), (pointer: coarse) and (max-height: 500px)';

/** Every value a stylesheet gives a custom property on a selector, under exactly these at-rule conditions. */
function values(source, selector, prop, conditions = []) {
  return source.rules
    .filter((rule) => rule.selectors.includes(selector) && rule.conditions.join('|') === conditions.join('|'))
    .flatMap((rule) => rule.declarations.filter((declaration) => declaration.prop === prop).map((declaration) => declaration.value));
}

it('draws every line icon at one stroke: --icon-stroke mirrors STROKE_PX, 1.5px', () => {
  expect(values(index, ':root', '--icon-stroke')).toEqual([`${STROKE_PX}px`]);
  expect(STROKE_PX).toBe(1.5);
});

it('gives --ui-radius-lg the surface radius on desktop and 8px in the phone layout', () => {
  const [surface] = values(index, ':root', '--ui-radius');
  expect(surface).toBe('4px');
  expect(values(index, ':root', '--ui-radius-lg')).toEqual([surface]);
  expect(values(index, ':root', '--ui-radius-lg', [PHONE])).toEqual(['8px']);
});

it('rounds the phone composer family at twice the surface radius, whatever --ui-radius-lg is (TK-Q4)', () => {
  const family = sheet('components/terminal/mobile.css').rules.find((rule) => rule.selectors.includes('.shell-notice') && rule.declarations.some(({ prop }) => prop === '--term-composer-radius'));
  expect(family?.conditions).toEqual([PHONE]);
  expect(family.selectors).toEqual(expect.arrayContaining(['.terminal-composer', '.shell-notice', '.shell-notice-tab', '.t-branch-anchors-list', '.interrupted-notice-list']));
  expect(family.declarations.find(({ prop }) => prop === '--term-composer-radius').value).toBe('calc(var(--ui-radius) * 2)');
  expect(values(index, ':root', '--term-composer-radius')).toEqual(['var(--ui-radius)']);
});

it('keeps the phone composer free of an accent focus border or ring (owner 2026-12-19)', () => {
  const mobile = sheet('components/terminal/mobile.css');
  const at = (prop) => values(mobile, '.terminal-composer', prop, [PHONE]);
  expect(at('--term-composer-border')).toHaveLength(1);
  expect(at('--term-composer-border-focus')).toEqual(['var(--term-composer-border)']);
  expect(at('--term-composer-shadow').join(' ')).not.toContain('--term-accent');
});
