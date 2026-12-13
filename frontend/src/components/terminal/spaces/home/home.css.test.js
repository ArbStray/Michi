import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'home.css'), 'utf8');

it('limits only the Pages Home lead paragraph to the owner’s 75-character measure', () => {
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , body]) => /max-width:\s*36em/.test(body));
  expect(rules).toHaveLength(1);
  expect(rules[0][1].trim()).toBe(".spaces-home:not(.spaces-ws-home) [data-segment='lead'] .michi-doc-block:first-child [data-michi-block='markdown'] .prose > p:first-of-type");
});
