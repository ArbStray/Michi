import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// jsdom applies no stylesheet, so this reads the sheet.
const here = dirname(fileURLToPath(import.meta.url));
const index = readFileSync(join(here, '../../index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ');
const PHONE = '@media (max-width: 700px), (pointer: coarse) and (max-height: 500px)';

it('grounds what I said like a card on the desktop and leaves the phone its 4% lift (owner 2026-12-23)', () => {
  expect(index).toContain('background: var(--term-user-bubble-alt, var(--term-user-bubble-bg)); }');
  expect(index).toContain(`${PHONE} { .terminal-message-user { background: var(--term-user-bubble-bg); } }`);
  expect(index).toContain('--term-user-bubble-bg: var(--term-lift-bg);');
});
