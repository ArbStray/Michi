import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// jsdom applies no stylesheet, so this reads the sheet.
const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, 'sidebar.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ');

it('rests the desktop row\'s + faint and leaves the phone drawer\'s buttons as they were (owner 2026-12-23)', () => {
  // The drawer's row has no data-new-thread (SidebarChrome.tsx), so its buttons keep --term-mid.
  expect(css).toContain('.sidebar-view-search { position: relative; margin-left: auto; flex: none; width: 26px; height: 26px; color: var(--term-mid); }');
  // No heavier than that rule, so .t-icon-btn's hover and press still set the colour.
  expect(css).toContain(':where(.sidebar-view-bar[data-new-thread]) .sidebar-view-search { color: var(--term-faint); }');
  expect(css.indexOf(':where(.sidebar-view-bar[data-new-thread]) .sidebar-view-search')).toBeGreaterThan(css.indexOf('.sidebar-view-search { position: relative;'));
});
