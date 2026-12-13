import { expect, test, type Page, type Route } from '@playwright/test';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';

/**
 * Picking another file in a Review (design-ba/g2 runs-review-diff-flash, owner
 * 2026-11-30): while the new file's diff is fetched the previous file's head and
 * diff stay on screen together, "Loading diff…" shows only once the wait passes
 * SPINNER_DELAY_MS, and a file whose diff the pane already holds lands in the
 * click's own frame. No motion anywhere on this path (MO-03).
 *
 * Hermetic: mockApi answers everything; the CR's source and files are answered
 * here, one of them held open until the test lets it go.
 */

const FILES = ['Pkg/src/a.ts', 'Pkg/src/b.ts', 'Pkg/src/c.ts'];
const CR_REF = { kind: 'cr', crId: 'CR-123456', pair: { from: 'base', to: 1 } };

const diffOf = (path: string) => ({
  path, fullContext: true,
  lines: [
    { t: ' ', o: 1, n: 1, s: `// ${path}` },
    { t: '+', n: 2, s: `only in ${path.split('/').pop()}` },
    { t: ' ', o: 2, n: 3, s: 'export {};' },
  ],
});

interface Frame { t: number; head: string | null; held: string | null; busy: boolean; loading: string | null; diff: string | null; empty: boolean }

async function record(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__frames = [];
    w.__stop = false;
    const t0 = performance.now();
    const tick = () => {
      const main = document.querySelector<HTMLElement>('[data-pane-kind="review"] .review-body__main');
      if (main) {
        const status = main.querySelector<HTMLElement>('.ui-loading-note [role="status"]');
        const hold = main.querySelector<HTMLElement>('.review-hold');
        w.__frames.push({
          t: performance.now() - t0,
          head: main.querySelector<HTMLElement>('.review-file-head__path')?.textContent ?? null,
          held: hold?.getAttribute('data-held-path') ?? null,
          busy: hold?.getAttribute('aria-busy') === 'true',
          loading: status?.textContent || null,
          diff: main.querySelector<HTMLElement>('.review-diff')?.textContent?.match(/only in (\w+\.ts)/)?.[1] ?? null,
          empty: main.childElementCount === 0,
        });
      }
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return async (): Promise<Frame[]> => page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__stop = true;
    return w.__frames;
  });
}

test('another file keeps the previous head and diff until its own lands, says Loading only after the delay, and a held file lands at once', async ({ page }) => {
  const holds = new Map<string, Route>();
  const reads = new Map<string, number>();
  let hold: string | null = null;
  await installMockApi(page, {
    streamEvents: [{ event: 'chunk', data: { text: 'Looking at CR-123456 now.' } }, { event: 'done', data: { stopReason: 'end_turn' } }],
    custom: async (route: Route) => {
      const url = new URL(route.request().url());
      const path = url.pathname.replace(/^.*\/api/, '');
      if (route.request().method() !== 'GET') return false;
      if (path === '/review/source') {
        await route.fulfill({ json: { ref: CR_REF, files: FILES.map((p) => ({ path: p, status: 'M', additions: 1, deletions: 0, newBlobId: `${p}@1` })), threads: [] } });
        return true;
      }
      if (path === '/review/file') {
        const file = url.searchParams.get('path')!;
        reads.set(file, (reads.get(file) ?? 0) + 1);
        if (file === hold) { holds.set(file, route); return true; }
        await route.fulfill({ json: diffOf(file) });
        return true;
      }
      return false;
    },
  });
  // Wide enough for the file list beside the diff (COMPACT_BELOW).
  await page.setViewportSize({ width: 1800, height: 900 });
  await bootWithWorkspace(page);
  await page.locator(COMPOSER_EDITOR).first().fill('What is left on CR-123456?');
  await page.getByRole('button', { name: /Send \(Enter\)/ }).click();
  await page.getByTestId('pane-review-toggle').click();
  const review = page.locator('[data-pane-kind="review"]');
  const main = review.locator('.review-body__main');
  const row = (name: string) => review.locator('.review-tree__base', { hasText: name });
  await expect(row('a.ts')).toBeVisible();
  await row('a.ts').click();
  await expect(main.locator('.review-diff')).toContainText('only in a.ts');

  // b.ts, held: a.ts stays whole, silent until the delay, then busy and saying so; b lands in one frame.
  hold = 'Pkg/src/b.ts';
  const readB = await record(page);
  await main.press('j');
  await expect.poll(() => holds.has('Pkg/src/b.ts')).toBe(true);
  await main.press('v');
  await expect(review.getByRole('checkbox', { name: 'Viewed b.ts' })).not.toBeChecked();
  await expect(review.locator('.review-cap__chip-name')).toHaveText('b.ts');
  await page.waitForTimeout(450);
  await holds.get('Pkg/src/b.ts')!.fulfill({ json: diffOf('Pkg/src/b.ts') });
  await expect(main.locator('.review-diff')).toContainText('only in b.ts');
  await page.waitForTimeout(50);
  const b = await readB();
  const during = b.filter((f) => f.held);
  expect(during.length, 'frames holding a.ts').toBeGreaterThan(10);
  for (const f of during) {
    expect(f.head, `head at ${f.t}ms`).toBe('Pkg/src/a.ts');
    expect(f.diff, `diff at ${f.t}ms`).toBe('a.ts');
  }
  const spoke = during.filter((f) => f.loading);
  expect(spoke.length, 'frames saying Loading diff…').toBeGreaterThan(0);
  expect(Math.min(...spoke.map((f) => f.t)), 'first Loading frame').toBeGreaterThanOrEqual(180);
  for (const f of during.filter((f) => !f.loading)) expect(f.busy, `busy before saying so at ${f.t}ms`).toBe(false);
  for (const f of spoke) expect(f.busy, `busy while saying so at ${f.t}ms`).toBe(true);
  expect(b.filter((f) => f.empty), 'empty frames').toEqual([]);
  expect(b.filter((f) => f.head === 'Pkg/src/b.ts' && f.diff !== 'b.ts'), 'frames with the new head over the old diff').toEqual([]);
  expect(b.filter((f) => f.head === 'Pkg/src/b.ts' && f.loading), 'frames with the new head over a Loading line').toEqual([]);
  // No motion on this path: nothing animates in the diff area while it holds or lands.
  expect(await main.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);

  // c.ts answers within the delay: no Loading frame, b.ts held until c lands.
  hold = null;
  const readC = await record(page);
  await row('c.ts').click();
  await expect(main.locator('.review-diff')).toContainText('only in c.ts');
  await page.waitForTimeout(50);
  const c = await readC();
  expect(c.filter((f) => f.loading), 'Loading frames on a fast read').toEqual([]);
  expect(c.filter((f) => f.head === 'Pkg/src/c.ts' && f.diff !== 'c.ts'), 'frames with c.ts head over another diff').toEqual([]);

  // a.ts again: the pane holds its diff, so it lands in the click's frame, with no new read.
  const readA = await record(page);
  await row('a.ts').click();
  await expect(main.locator('.review-diff')).toContainText('only in a.ts');
  await page.waitForTimeout(50);
  const a = await readA();
  expect(a.filter((f) => f.held || f.loading), 'held or Loading frames on a cached file').toEqual([]);
  const switched = a.findIndex((f) => f.head === 'Pkg/src/a.ts');
  expect(switched).toBeGreaterThanOrEqual(0);
  expect(a[switched].diff).toBe('a.ts');
  expect(reads.get('Pkg/src/a.ts')).toBe(1);
});
