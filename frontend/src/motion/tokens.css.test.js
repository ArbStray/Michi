import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { DUR, EASE, TRANSITION } from './tokens';

// Vitest stubs CSS imports (css: false), so index.css is read from disk.
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'index.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');

function token(name) {
  const value = css.match(new RegExp(`--${name}:\\s*([^;]+);`))?.[1];
  if (!value) throw new Error(`index.css has no --${name}`);
  return value.trim();
}

function seconds(name) {
  const [, amount, unit] = token(name).match(/^([\d.]+)(ms|s)$/) ?? [];
  if (!amount) throw new Error(`--${name} is not a duration`);
  return unit === 'ms' ? Number(amount) / 1000 : Number(amount);
}

it('mirrors the CSS motion tokens in motion/tokens.ts', () => {
  const oneShot = ['quick', 'soft', 'brief', 'dismiss', 'enter', 'exit', 'move', 'collapse', 'scrim-exit', 'decay', 'slow'];
  for (const name of oneShot) {
    const key = name.replace(/-(\w)/g, (_, letter) => letter.toUpperCase());
    expect(DUR[key], `--t-${name}`).toBeCloseTo(seconds(`t-${name}`), 6);
  }
});

it('names each CSS easing curve after the EASE entry it copies', () => {
  const curve = (name) => token(name).match(/^cubic-bezier\(([^)]+)\)$/)?.[1].split(',').map((n) => Number(n.trim()));
  const mirrored = { 't-ease': 'term', 't-ease-responsive': 'responsive', 't-ease-sticky': 'sticky', 't-ease-expressive': 'expressive' };
  for (const [name, key] of Object.entries(mirrored)) expect(curve(name), `--${name}`).toEqual(EASE[key]);
  // Every --t-ease* token is one of these: a curve CSS names is a curve EASE names.
  const declared = [...css.matchAll(/--(t-ease[\w-]*):/g)].map((match) => match[1]);
  expect([...new Set(declared)].sort()).toEqual(Object.keys(mirrored).sort());
});

it('lets exits hold, then go: --t-exit rides the sticky curve wherever a rule sets a curve for it', () => {
  expect(DUR.exit).toBe(0.165);
  expect(EASE.sticky).toEqual([1, 0, 0.83, 1]);
  expect(TRANSITION.exit).toEqual({ duration: DUR.exit, ease: EASE.sticky });
  const src = join(dirname(fileURLToPath(import.meta.url)), '..');
  const others = [];
  for (const path of stylesheets(src)) {
    for (const [, selector, body] of rulesOf(readFileSync(path, 'utf8'))) {
      if (!body.includes('var(--t-exit)')) continue;
      const lines = body.split(';').map((line) => line.trim());
      const where = `${relative(src, path)}: ${selector.replace(/\s+/g, ' ')}`;
      // Each part of a transition that runs on --t-exit, and the rule's own curve when it only sets the duration.
      const timed = lines.flatMap((line) => (/^transition\s*:/.test(line)
        ? line.replace(/^transition\s*:/, '').split(/,(?![^()]*\))/).filter((part) => part.includes('var(--t-exit)'))
        : /^transition-timing-function\s*:/.test(line) ? [line] : []));
      if (lines.some((line) => /^transition-duration\s*:\s*var\(--t-exit\)/.test(line)) && !lines.some((line) => /^transition-timing-function\s*:/.test(line))) {
        others.push(`${where} sets no curve`);
      }
      for (const part of timed) {
        const curves = part.replace(/^transition-timing-function\s*:/, '').match(/cubic-bezier\([^)]*\)|var\(--t-ease[\w-]*\)|\bease(?:-in-out|-in|-out)?\b|\blinear\b/g) ?? [];
        if (curves.length !== 1 || curves[0] !== 'var(--t-ease-sticky)') others.push(`${where} { ${part.trim()} }`);
      }
    }
  }
  expect(others).toEqual([]);
});

it('cuts CSS motion under the OS setting exactly as under Settings › Reduce motion', () => {
  const declarations = (block) => (block ?? '').split(';').map((line) => line.trim()).filter(Boolean);
  const app = css.match(/:root\[data-reduce-motion='on'\] \*,\s*:root\[data-reduce-motion='on'\] \*::before,\s*:root\[data-reduce-motion='on'\] \*::after \{([^}]*)\}/)?.[1];
  const os = css.match(/@media \(prefers-reduced-motion: reduce\) \{\s*\*,\s*\*::before,\s*\*::after \{([^}]*)\}/)?.[1];
  expect(declarations(app)).toContain('animation-iteration-count: 1 !important');
  expect(declarations(os)).toEqual(declarations(app));
});

// Every stylesheet, as [conditions, selector, declarations] for each rule.
function rulesOf(text) {
  const rules = [];
  const open = [];
  let buffer = '';
  for (const char of text.replace(/\/\*[\s\S]*?\*\//g, '')) {
    if (char === '{') { open.push(buffer.trim()); buffer = ''; continue; }
    if (char !== '}') { buffer += char; continue; }
    const head = open.pop() ?? '';
    if (!head.startsWith('@')) rules.push([open.filter((outer) => outer.startsWith('@')).join(' '), head, buffer]);
    buffer = '';
  }
  return rules;
}

function stylesheets(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return stylesheets(path);
    return entry.name.endsWith('.css') ? [path] : [];
  });
}

it('gives no time back under reduced motion: the catch-all cuts every CSS animation and transition, fades too', () => {
  const app = css.match(/:root\[data-reduce-motion='on'\] \*,\s*:root\[data-reduce-motion='on'\] \*::before,\s*:root\[data-reduce-motion='on'\] \*::after \{([^}]*)\}/)?.[1] ?? '';
  for (const cut of ['animation-duration', 'animation-delay', 'transition-duration', 'transition-delay']) {
    expect(app, cut).toMatch(new RegExp(`${cut}: 0(?:\\.01)?ms !important`));
  }
  // A rule under either trigger may stop motion or change an end state; it never sets a duration or delay of its own.
  const src = join(dirname(fileURLToPath(import.meta.url)), '..');
  const kept = [];
  for (const path of stylesheets(src)) {
    for (const [conditions, selector, body] of rulesOf(readFileSync(path, 'utf8'))) {
      if (!/prefers-reduced-motion:\s*reduce/.test(conditions) && !/data-reduce-motion/.test(selector)) continue;
      for (const line of body.split(';').map((text) => text.trim())) {
        const [, prop, value] = line.match(/^((?:animation|transition)(?:-duration|-delay)?)\s*:\s*(.*)$/) ?? [];
        if (!prop) continue;
        const times = value.replace(/!important/, '').match(/var\(--t-[\w-]+\)|(?<![\w.-])\d*\.?\d+m?s\b/g) ?? [];
        if (times.some((time) => !/^0(?:\.01)?m?s$/.test(time))) kept.push(`${relative(src, path)}: ${selector.replace(/\s+/g, ' ')} { ${line} }`);
      }
    }
  }
  expect(kept).toEqual([]);
});
