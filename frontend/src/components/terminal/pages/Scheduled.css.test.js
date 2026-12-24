import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// jsdom applies no stylesheet, so this reads the sheet.
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'Scheduled.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const body = (selector) => {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at)).replace(/\s+/g, ' ').trim();
};

it('draws the desktop list\'s last run as a muted check or an amber dot beside "Needs you" (owner 2026-12-23)', () => {
  const done = body(".sched-status-dot[data-mark='done']");
  expect(done).toContain('background: none;');
  expect(done).toContain('color: var(--term-muted);');
  expect(body(".sched-status-dot[data-mark='needs-you']")).toBe('background: var(--term-waiting);');
  expect(body('.sched-last-status[data-needs-you]')).toBe('color: var(--term-waiting-text);');
  // They come after the tones they replace: equal specificity, so the later rule wins.
  expect(css.indexOf(".sched-status-dot[data-mark='done']")).toBeGreaterThan(css.indexOf(".sched-status-dot[data-tone='ok']"));
  expect(css.indexOf(".sched-status-dot[data-mark='needs-you']")).toBeGreaterThan(css.indexOf(".sched-status-dot[data-tone='error']"));
});

it('leaves a job\'s own runs and the phone the green dot and the red cross', () => {
  expect(body(".sched-status-dot[data-tone='ok']")).toBe('background: var(--term-digest);');
  expect(body(".sched-status-dot[data-tone='error']")).toBe('background: var(--term-danger);');
  expect(body(".sched-status-dot[data-mark='failed']")).toContain('color: var(--term-danger-text);');
  expect(body('.sched-last-status')).toContain('color: var(--term-mid);');
});
