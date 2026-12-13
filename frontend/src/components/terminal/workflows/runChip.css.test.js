import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('run chip time', () => {
  it('keeps the status text color at full opacity', () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'runChip.css'), 'utf8');
    const time = css.match(/\.run-chip__time\s*\{([^}]*)\}/)?.[1];
    expect(time).toBeDefined();
    expect(time).not.toMatch(/\bopacity\s*:/);
  });
});
