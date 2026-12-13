import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'spaces.css'), 'utf8');

it('keeps text-field sizing off the native enrollment checkbox and places its label beside it', () => {
  expect(css).not.toMatch(/\.spaces-modal input\s*[{,]/);
  expect(css).toMatch(/\.spaces-modal \.spaces-maintenance-enrollment\s*\{[^}]*flex-direction: row/);
  const checkbox = /\.spaces-maintenance-enrollment input\[type='checkbox'\]\s*\{([^}]*)\}/.exec(css)?.[1];
  expect(checkbox).toContain('width: 14px;');
  expect(checkbox).toContain('height: 14px;');
  expect(checkbox).toContain('accent-color: var(--term-accent);');
});
