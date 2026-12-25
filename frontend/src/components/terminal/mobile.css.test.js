import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const dir = dirname(fileURLToPath(import.meta.url));
const sheet = (path) => readFileSync(join(dir, path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const css = sheet('mobile.css');

/** The border-radius each rule of a sheet gives a selector, in order. */
const radii = (text, selector) => [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, selectors]) => selectors.split(',').some((each) => each.trim() === selector))
  .flatMap(([, , body]) => [...body.matchAll(/border-radius:([^;]+)/g)].map(([, value]) => value.trim()));

it('gives the shell notices and the anchor and interrupted lists the composer’s corners on the phone, and keeps conversation cards square', () => {
  const composer = ['var(--term-composer-radius)'];
  expect(radii(css, '.shell-notices .shell-notice')).toEqual(composer);
  expect(radii(css, '.shell-notices .shell-notice-tab')).toEqual(composer);
  expect(radii(sheet('../../index.css'), '.t-branch-anchors-list')).toEqual(composer);
  expect(radii(sheet('../../index.css'), '.interrupted-notice-list')).toEqual(composer);
  expect(radii(sheet('workflows/WorkflowRunCard.css'), '.workflow-run-card')).toEqual(['0']);
  for (const card of ['.workflow-run-card', '.mm-card']) expect(radii(css, card)).toEqual([]);
});

it('keeps the disabled send plate visible at rest', () => {
  expect(css).not.toMatch(/\[data-collapsed\][^{]*\.t-action-btn:disabled\s*\{[^}]*display:\s*none/);
});
