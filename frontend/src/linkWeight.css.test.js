import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// A text link keeps the weight of the words around it; its ink and underline
// mark it (states.md, Link row). @tailwindcss/typography gives `.prose a` 500,
// so index.css resets it to inherit.
const root = dirname(fileURLToPath(import.meta.url));
const cssFiles = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : cssFiles(path);
  return path.endsWith('.css') ? [path] : [];
});
const rules = (file) => [...readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(([, selector, body]) => ({ file: relative(root, file), selector: selector.trim().replace(/\s+/g, ' '), body }));
// A selector whose subject is an <a>: `a`, `a[href]`, `a:hover`, `a.ui-link`.
const targetsAnchor = (selector) => selector.split(',').some((part) => /(?:^|[\s>+~(])a(?:$|[[:.\s)])/.test(part.trim()));

it('resets the typography plugin’s 500 so a prose link takes its surroundings’ weight', () => {
  const reset = rules(join(root, 'index.css')).find(({ selector }) => selector === ':where(.prose) a');
  expect(reset?.body).toMatch(/font-weight:\s*inherit/);
});

it('gives no link a weight of its own', () => {
  const weighted = cssFiles(root).flatMap(rules)
    .filter(({ selector, body }) => targetsAnchor(selector) && /font-weight:\s*(?!inherit\b)[^\s;]/.test(body))
    .map(({ file, selector }) => `${file} ${selector}`);
  expect(weighted).toEqual([]);
});
