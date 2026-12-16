import { expect, test, type Locator, type Page } from '@playwright/test';
import type { PageBlock, PageDto } from 'michi-shared';
import { installMockApi } from '../fixtures/mockApi';
import { openArea } from '../fixtures/shell';
import { createSpacesLiveUpdatesMock, liveAssistant, liveWorkspace, LIVE_HOME_ID, LIVE_PAGE_ID } from '../fixtures/spacesLiveUpdatesFixtures';

// Blocks someone else (the page assistant, a conversation, Pages upkeep) writes
// into an open Space page (design-ba/g4 at 71ee56ed8, approved 2026-11-30):
// new blocks rise 6px and fade in over 200ms, 40ms apart (the Pages Home
// recipe, TR-29); blocks they remove collapse out over 160ms (the owner's
// TR-36 exception for open pages); the person's own saves re-render in one
// frame. Under reduced motion the arrival is a fade and the removed block only
// fades before it goes. A block they rewrite in place (#sec-rewrite) lights
// with the in-view landing tint and decays over --t-slow; reduced motion holds
// the tint still for as long.

interface Sample { id: string; frame: number; t: number; opacity: number; transform: string; height: number; leaving: boolean; inert: boolean; flash: boolean; bg: string }

/** Records every top-level block of the page's list each frame until `read` is called. */
async function record(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __samples: Sample[]; __stop: boolean };
    w.__samples = [];
    w.__stop = false;
    const t0 = performance.now();
    let frame = 0;
    const tick = () => {
      const list = document.querySelector<HTMLElement>('main .michi-doc-blocks[data-native-page]');
      frame += 1;
      for (const el of list?.querySelectorAll<HTMLElement>(':scope > .michi-doc-block[data-block-id]') ?? []) {
        const style = getComputedStyle(el);
        w.__samples.push({ id: el.dataset.blockId ?? '', frame, t: performance.now() - t0, opacity: Number(style.opacity), transform: style.transform,
          height: el.getBoundingClientRect().height, leaving: el.hasAttribute('data-leaving'), inert: el.hasAttribute('inert'),
          flash: el.hasAttribute('data-rewrite-flash'), bg: style.backgroundColor });
      }
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return async (): Promise<Sample[]> => page.evaluate(() => {
    const w = window as unknown as { __samples: Sample[]; __stop: boolean };
    w.__stop = true;
    return w.__samples;
  });
}

const settled = (list: Locator) => expect.poll(() => list.evaluate((el) => ({
  animations: el.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length,
  leaving: el.querySelectorAll('[data-leaving]').length,
}))).toEqual({ animations: 0, leaving: 0 });

const of = (samples: Sample[], id: string) => samples.filter((s) => s.id === id);
/** Whether some frame shows `first` well under way while `second` is still transparent: `second` waits its stagger. */
const waits = (samples: Sample[], first: string, second: string) => of(samples, first).some((a) => a.opacity > 0.3 && of(samples, second).some((b) => b.frame === a.frame && b.opacity === 0));
const TRANSPARENT = 'rgba(0, 0, 0, 0)';

async function boot(page: Page, pageId = LIVE_PAGE_ID) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.addInitScript(() => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, terminalPalette: 'bone', uiFont: 'Geist' }));
    localStorage.setItem('michi:migrated', '1');
  });
  const mock = createSpacesLiveUpdatesMock();
  await installMockApi(page, { workspaces: [liveWorkspace, liveAssistant], custom: mock.handle });
  await page.goto('/');
  await expect(page.locator('.home-page')).toBeVisible();
  await openArea(page, 'spaces');
  await page.locator('.spaces-side').getByRole('button', { name: 'Release work', exact: true }).click();
  if (pageId === LIVE_PAGE_ID) await page.locator('.spaces-home-space-card').filter({ hasText: 'Live release' }).click();
  const main = page.getByRole('main', { name: pageId === LIVE_PAGE_ID ? 'Live release' : 'Release work', exact: true });
  const list = main.locator('.michi-doc-blocks[data-native-page]');
  await expect(list.locator('[data-block-id="live-status"]')).toContainText('Release status: draft.');
  // The page's own copy has settled: what the quiet window (FRESH_MS) covers is the page loading.
  await page.waitForTimeout(1300);
  /** Saves the page as `by` and lets the open page read it again (its visible poll refreshes on focus). */
  const save = async (by: 'agent' | 'user', change: (blocks: PageBlock[]) => PageBlock[]) => {
    const previous = mock.pages.get(pageId)!;
    const next: PageDto = { ...previous, revision: previous.revision + 1, viewVersion: previous.viewVersion + 1, updatedAt: previous.updatedAt + 1000, updatedBy: by, blocks: change(previous.blocks) };
    mock.pages.set(pageId, next);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  };
  const markdown = (id: string, text: string, rev = 1): PageBlock => ({ id, rev, type: 'markdown', text });
  return { errors, list, save, markdown };
}

test('blocks the agent writes rise in 40ms apart and the one it removes collapses out; the person\'s own save lands in one frame', async ({ page }) => {
  const { errors, list, save, markdown } = await boot(page);

  let read = await record(page);
  await save('agent', (blocks) => [...blocks.filter((block) => block.id !== 'background-5'), markdown('new-1', 'Next: confirm the launch date.'), markdown('new-2', 'Then: run the smoke tests.'), markdown('new-3', 'Last: tag the release.')]);
  await expect(list.locator('[data-block-id="new-3"]')).toBeVisible();
  await settled(list);
  await expect(list.locator('[data-block-id="background-5"]')).toHaveCount(0);
  let samples = await read();

  // Each new block starts transparent and 6px low, and fades up through the frames between.
  for (const id of ['new-1', 'new-2', 'new-3']) {
    const frames = of(samples, id);
    expect(frames[0].opacity, `${id} starts transparent`).toBeLessThan(0.3);
    expect(frames.find((s) => s.opacity > 0.01)?.transform, `${id} starts low`).toMatch(/matrix\(1, 0, 0, 1, 0, [0-5]\.?\d*\)|matrix\(1, 0, 0, 1, 0, 6\)/);
    expect(frames.filter((s) => s.opacity > 0.05 && s.opacity < 0.95).length, `${id} fades through frames between`).toBeGreaterThanOrEqual(3);
    expect(frames.at(-1)).toMatchObject({ opacity: 1, transform: 'none' });
  }
  // 40ms apart: the second is still transparent while the first shows, and so on.
  expect(waits(samples, 'new-1', 'new-2'), 'new-2 waits for new-1').toBe(true);
  expect(waits(samples, 'new-2', 'new-3'), 'new-3 waits for new-2').toBe(true);
  // The one the agent removed: inert from the first leaving frame, its height closing over the frames between.
  const gone = of(samples, 'background-5');
  const leaving = gone.filter((s) => s.leaving);
  expect(leaving.length, 'frames while it collapses').toBeGreaterThanOrEqual(3);
  expect(leaving.every((s) => s.inert), 'inert while it goes').toBe(true);
  const heights = leaving.map((s) => Math.round(s.height));
  expect(heights[0]).toBeGreaterThan(heights.at(-1)!);
  expect(new Set(heights).size, 'heights between full and closed').toBeGreaterThanOrEqual(3);
  heights.slice(1).forEach((h, i) => expect(h, `frame ${i + 1} never grows back`).toBeLessThanOrEqual(heights[i] + 0.5));

  // The person's own save, from here or another machine: the new block is simply there, the removed one simply gone.
  read = await record(page);
  await save('user', (blocks) => [...blocks.filter((block) => block.id !== 'background-4'), markdown('mine', 'My own note.')]);
  await expect(list.locator('[data-block-id="mine"]')).toBeVisible();
  await expect(list.locator('[data-block-id="background-4"]')).toHaveCount(0);
  await page.waitForTimeout(250);
  samples = await read();
  expect(of(samples, 'mine').every((s) => s.opacity === 1 && s.transform === 'none'), 'own block settled').toBe(true);
  expect(of(samples, 'background-4').some((s) => s.leaving), 'own delete in one frame').toBe(false);

  // Reduced motion is no motion: the new block is there with no rise and no fade, and the removed one is gone at once.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  read = await record(page);
  await save('agent', (blocks) => [...blocks.filter((block) => block.id !== 'background-3'), markdown('new-4', 'Reduced: simply there.')]);
  await expect(list.locator('[data-block-id="new-4"]')).toBeVisible();
  await settled(list);
  await expect(list.locator('[data-block-id="background-3"]')).toHaveCount(0);
  samples = await read();
  const reduced = of(samples, 'new-4');
  const fading = (s: Sample) => s.opacity > 0 && s.opacity < 1;
  expect(reduced.filter(fading), 'no frame of a fade').toEqual([]);
  expect(reduced.at(-1)!.opacity).toBe(1);
  expect(reduced.every((s) => s.transform === 'none'), 'no rise').toBe(true);
  const reducedGone = of(samples, 'background-3').filter((s) => s.leaving);
  // Motion takes a skipped exit out a frame or two after the save.
  expect(reducedGone.length, 'gone at once').toBeLessThanOrEqual(3);
  expect(reducedGone.filter(fading), 'no frame of a fade out').toEqual([]);
  expect(errors).toEqual([]);
});

test('a block the agent rewrites in place lights once and decays; the person\'s own edit does not', async ({ page }) => {
  const { errors, list, save } = await boot(page);
  const status = list.locator('[data-block-id="live-status"]');
  const rewrite = (by: 'agent' | 'user', text: string) => save(by, (blocks) => blocks.map((block) => block.id === 'live-status' ? { ...block, type: 'markdown' as const, text, rev: block.rev + 1 } : block));

  let read = await record(page);
  await rewrite('agent', 'Release status: QA approved.');
  await expect(status).toContainText('QA approved');
  await expect(status).toHaveAttribute('data-rewrite-flash', '');
  await expect(status).not.toHaveAttribute('data-rewrite-flash', '', { timeout: 2_000 });
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  let samples = of(await read(), 'live-status');
  const lit = samples.filter((s) => s.flash);
  expect(lit.length, 'frames while it is lit').toBeGreaterThanOrEqual(10);
  // There at once, then decaying: the tint's alpha falls through the frames and ends clear.
  const alpha = (bg: string) => { const m = bg.match(/rgba?\(([^)]+)\)/); return m ? Number(m[1].split(',')[3] ?? 1) : 0; };
  expect(lit[0].bg).not.toBe(TRANSPARENT);
  expect(alpha(lit[0].bg)).toBeGreaterThan(alpha(lit[Math.floor(lit.length / 2)].bg));
  expect(alpha(lit[Math.floor(lit.length / 2)].bg)).toBeGreaterThan(alpha(lit.at(-1)!.bg));
  expect(samples.at(-1)!.bg).toBe(TRANSPARENT);
  // Neither the words' change nor the tint moves the block.
  expect(samples.every((s) => s.transform === 'none' && s.opacity === 1)).toBe(true);
  expect(list.locator('[data-rewrite-flash]')).toHaveCount(0);

  // The person's own edit, saved here or on another machine: no mark.
  read = await record(page);
  await rewrite('user', 'Release status: shipped.');
  await expect(status).toContainText('shipped');
  await page.waitForTimeout(200);
  expect(of(await read(), 'live-status').some((s) => s.flash)).toBe(false);

  // Reduced motion: a still tint for as long as the flash would have run.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  read = await record(page);
  await rewrite('agent', 'Release status: archived.');
  await expect(status).toContainText('archived');
  await expect(status).toHaveAttribute('data-rewrite-flash', '');
  await expect(status).not.toHaveAttribute('data-rewrite-flash', '', { timeout: 2_000 });
  // The tint goes with the attribute on the next style pass: let two frames record it before reading.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  samples = of(await read(), 'live-status');
  const still = samples.filter((s) => s.flash);
  expect(still.length).toBeGreaterThanOrEqual(10);
  // The catch-all (index.css) turns the tint's arrival into a 0.01ms transition, so a frame or two pass before it shows;
  // from then on it holds one colour.
  const tinted = still.filter((s) => s.bg !== TRANSPARENT);
  expect(tinted.length).toBeGreaterThanOrEqual(10);
  expect(new Set(tinted.map((s) => s.bg)).size, 'one colour while lit').toBe(1);
  expect(samples.at(-1)!.bg).toBe(TRANSPARENT);
  expect(errors).toEqual([]);
});


test('removing a held check-in image makes no media request', async ({ page }) => {
  const { list, save, markdown } = await boot(page);
  const image = 'https://example.com/held-chart.png';
  const requests: string[] = [];
  await page.route(image, async (route) => {
    requests.push(route.request().url());
    await route.abort();
  });
  await save('agent', (blocks) => [{ ...markdown('held', `![Chart](${image})`),
    sources: [{ nodeId: 'n-cmph-r1', turnId: 'cmp-r1', assistantId: 'self-n-cmph-r1-cmp-r1' }] }, ...blocks]);
  const held = list.locator('[data-block-id="held"]');
  await expect(held.getByRole('button', { name: 'Load images' })).toBeVisible();
  await settled(list);
  await save('agent', (blocks) => blocks.filter((block) => block.id !== 'held'));
  await expect(held).toHaveCount(0);
  expect(requests).toEqual([]);
});

test('the last block in a workspace Home collapses before its segment disappears', async ({ page }) => {
  const { save } = await boot(page, LIVE_HOME_ID);
  await save('user', (blocks) => blocks.slice(0, 1));
  await expect(page.locator('[data-segment="rest"]')).toHaveCount(0);
  const read = await record(page);
  await save('agent', () => []);
  await expect(page.locator('[data-segment="lead"]')).toHaveCount(0);
  const leaving = of(await read(), 'live-status').filter((sample) => sample.leaving);
  expect(leaving.length).toBeGreaterThan(0);
  expect(leaving.every((sample) => sample.inert)).toBe(true);
});
