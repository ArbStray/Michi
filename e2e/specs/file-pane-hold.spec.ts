import { expect, test, type Page, type Route } from '@playwright/test';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';

/**
 * The File pane's waits (design-ba/g2, owner 2026-11-30): a read that lands
 * within SPINNER_DELAY_MS paints no "Loading…" frame, a slow one says so only
 * once the delay has passed, and a Reload keeps the content on screen (aria-busy)
 * until the new read lands. The notice that the file changed or went on disk
 * fades in with one arrival wash when it arrives while the pane is shown, and
 * stands still under reduced motion.
 *
 * Hermetic: mockApi intercepts /api/**; the file reads are answered here, held
 * open when the test wants a slow read, as artifact-refresh.spec.ts holds its
 * watch stream.
 */

interface Frame { t: number; loading: string | null; delayedBox: boolean; content: string | null; busy: boolean; footer: boolean }

/** Records the File pane every frame until `read` is called. */
async function record(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__frames = [];
    w.__stop = false;
    const t0 = performance.now();
    const tick = () => {
      const pane = document.querySelector<HTMLElement>('[data-pane-kind="file"]');
      if (pane) {
        const note = pane.querySelector<HTMLElement>('.ui-loading-note');
        const status = note?.querySelector<HTMLElement>('[role="status"]');
        const body = pane.querySelector<HTMLElement>('[data-file-body]');
        w.__frames.push({
          t: performance.now() - t0,
          loading: status ? status.textContent : null,
          delayedBox: !!note?.hasAttribute('data-delayed'),
          content: pane.querySelector<HTMLElement>('[data-file-body] .prose, [data-file-body] .file-source-code')?.textContent ?? null,
          busy: body?.getAttribute('aria-busy') === 'true',
          footer: !!pane.querySelector('[data-file-footer]'),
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

const readResult = (content: string, version: number) => ({
  content, path: 'notes.md', basename: 'notes.md', extension: 'md', size: content.length, modifiedAt: version,
});

/** Boots a chat whose reply links notes.md; `reads` decides each read's answer, fulfilled by the test. */
async function bootWithFileLink(page: Page, onRead: (route: Route, n: number) => Promise<void>) {
  let heldWatchRoute: Route | null = null;
  let readCount = 0;
  await installMockApi(page, {
    streamEvents: [
      { event: 'chunk', data: { text: 'See the file here: [open the notes file](notes.md)' } },
      { event: 'done', data: { stopReason: 'end_turn' } },
    ],
    custom: async (route: Route) => {
      const url = new URL(route.request().url());
      const path = url.pathname.replace(/^.*\/api/, '');
      const method = route.request().method();
      if (method === 'GET' && /^\/workspaces\/[^/]+\/watch\/stream$/.test(path)) { heldWatchRoute = route; return true; }
      if (method === 'POST' && /^\/workspaces\/[^/]+\/watch$/.test(path)) {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ watching: [] }) });
        return true;
      }
      if (method === 'GET' && /^\/artifacts\/[^/]+\/read$/.test(path)) {
        readCount += 1;
        await onRead(route, readCount);
        return true;
      }
      return false;
    },
  });
  await bootWithWorkspace(page);
  await page.locator(COMPOSER_EDITOR).first().fill('show me the notes');
  await page.getByRole('button', { name: /Send \(Enter\)/ }).click();
  const link = page.getByRole('link', { name: /open the notes file/i });
  await expect(link).toBeVisible({ timeout: 5_000 });
  return {
    link,
    pane: page.locator('[data-pane-kind="file"]'),
    pushDiskChange: async () => {
      await expect.poll(() => heldWatchRoute !== null, { timeout: 5_000 }).toBe(true);
      await heldWatchRoute!.fulfill({
        status: 200, contentType: 'text/event-stream', headers: { 'cache-control': 'no-cache' },
        body: `: connected\n\nevent: artifact_changed\ndata: ${JSON.stringify({ filePath: 'notes.md' })}\n\n`,
      });
    },
  };
}

const fulfil = (route: Route, content: string, version: number) =>
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(readResult(content, version)) });

test('a read that lands at once paints no Loading frame; a Reload keeps the content, busy, until the new one lands', async ({ page }) => {
  let held: Route | null = null;
  const { link, pane } = await bootWithFileLink(page, async (route, n) => {
    if (n === 1) await fulfil(route, '# Version ONE', 1);
    else held = route;
  });
  const read = await record(page);
  await link.click();
  await expect(pane.getByText('Version ONE')).toBeVisible({ timeout: 5_000 });
  await page.waitForTimeout(50);
  const fast = await read();
  expect(fast.length, 'frames recorded').toBeGreaterThan(0);
  expect(fast.filter((f) => f.loading), 'frames saying Loading on a fast read').toEqual([]);

  // Reload with the answer held: the old content and its footer stay, the body busy, and nothing says Loading;
  // the new content replaces them in one frame.
  const readSlow = await record(page);
  await pane.getByRole('button', { name: 'Reload file' }).click();
  await expect.poll(() => held !== null, { timeout: 5_000 }).not.toBeNull();
  await page.waitForTimeout(450);
  await fulfil(held!, '# Version TWO', 2);
  await expect(pane.getByText('Version TWO')).toBeVisible({ timeout: 5_000 });
  await page.waitForTimeout(50);
  const slow = await readSlow();
  const during = slow.filter((f) => f.busy);
  expect(during.length, 'frames holding Version ONE').toBeGreaterThan(10);
  for (const f of during) {
    expect(f.content, `content at ${f.t}ms`).toContain('Version ONE');
    expect(f.footer, `footer at ${f.t}ms`).toBe(true);
  }
  expect(slow.filter((f) => f.loading || f.delayedBox), 'Loading frames on a reload').toEqual([]);
  expect(slow.filter((f) => !f.content), 'frames with no content').toEqual([]);
  const landed = slow.findIndex((f) => f.content?.includes('Version TWO'));
  expect(landed).toBeGreaterThan(0);
  expect(slow[landed].busy, 'busy once the new content is there').toBe(false);
  expect(slow[landed - 1].content, 'the frame before').toContain('Version ONE');
});

test('the Files pane keeps the last preview, busy, while another file is read, and a fast first read paints no Loading frame', async ({ page }) => {
  const preview = (file: string) => {
    const content = `# ${file} content\n\n` + 'Text paragraph.\n\n'.repeat(100);
    return { content, path: file, basename: file, extension: 'md', size: content.length, modifiedAt: 1 };
  };
  const holds = new Map<string, Route>();
  let hold: string | null = null;
  await installMockApi(page, {
    streamEvents: [
      { event: 'artifact_saved', data: { name: 'notes', filePath: 'notes.md', size: 13, contextId: 'ctx-notes' } },
      { event: 'artifact_saved', data: { name: 'plan', filePath: 'plan.md', size: 12, contextId: 'ctx-plan' } },
      { event: 'chunk', data: { text: 'Saved both files.' } },
      { event: 'done', data: { stopReason: 'end_turn' } },
    ],
    custom: async (route: Route) => {
      const url = new URL(route.request().url());
      if (route.request().method() !== 'GET' || !/^\/artifacts\/[^/]+\/read$/.test(url.pathname.replace(/^.*\/api/, ''))) return false;
      const file = url.searchParams.get('path')!.split('/').pop()!;
      if (file === hold) { holds.set(file, route); return true; }
      await route.fulfill({ json: preview(file) });
      return true;
    },
  });
  await bootWithWorkspace(page);
  await page.locator(COMPOSER_EDITOR).first().fill('Save my files');
  await page.getByRole('button', { name: /Send \(Enter\)/ }).click();
  await expect(page.getByText('Saved both files.')).toBeVisible();
  await page.getByRole('button', { name: 'New pane', exact: true }).click();
  await page.locator('[data-pane-kind="launcher"]').getByRole('button', { name: 'Files' }).click();
  const files = page.locator('[data-pane-kind="files"]');
  const body = files.locator('[data-files-preview]');
  await expect(files.getByRole('button', { name: 'notes' })).toBeVisible();

  const sample = () => body.evaluate((el) => ({
    busy: el.getAttribute('aria-busy') === 'true',
    loading: el.querySelector('.ui-loading-note [role="status"]')?.textContent || null,
    content: el.querySelector('.prose, pre')?.textContent ?? null,
  }));
  // Frames: a loop in the page, read at the end, as the File pane's recorder does.
  await page.evaluate(() => {
    const w = window as unknown as { __pf: Array<{ t: number; busy: boolean; loading: string | null; content: string | null }>; __pstop: boolean };
    w.__pf = [];
    w.__pstop = false;
    const t0 = performance.now();
    const tick = () => {
      const el = document.querySelector<HTMLElement>('[data-files-preview]');
      if (el) w.__pf.push({ t: performance.now() - t0, busy: el.getAttribute('aria-busy') === 'true', loading: el.querySelector('.ui-loading-note [role="status"]')?.textContent || null, content: el.querySelector('.prose, pre')?.textContent ?? null });
      if (!w.__pstop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await files.getByRole('button', { name: 'notes' }).click();
  await expect(body).toContainText('notes.md content');
  const path = files.locator('span[title]').filter({ hasText: /notes\.md|plan\.md/ });
  await body.evaluate(el => { el.scrollTop = 250; });
  expect(await body.evaluate(el => el.scrollTop)).toBe(250);
  hold = 'plan.md';
  await files.getByRole('button', { name: 'plan' }).click();
  await expect.poll(() => holds.has('plan.md')).toBe(true);
  await page.waitForTimeout(450);
  expect(await sample()).toEqual({ busy: true, loading: null, content: expect.stringContaining('notes.md content') });
  await expect(files.getByRole('button', { name: 'plan' })).toHaveClass(/is-active/);
  await expect(path).toContainText('notes.md');
  expect(await body.evaluate(el => el.scrollTop)).toBe(250);
  await holds.get('plan.md')!.fulfill({ json: preview('plan.md') });
  await expect(body).toContainText('plan.md content');
  await expect(path).toContainText('plan.md');
  expect(await body.evaluate(el => el.scrollTop)).toBe(0);
  await page.waitForTimeout(50);
  const frames = await page.evaluate(() => {
    const w = window as unknown as { __pf: Array<{ t: number; busy: boolean; loading: string | null; content: string | null }>; __pstop: boolean };
    w.__pstop = true;
    return w.__pf;
  });
  expect(frames.filter((f) => f.loading), 'Loading frames').toEqual([]);
  const first = frames.findIndex((f) => f.content?.includes('notes.md content'));
  expect(first).toBeGreaterThanOrEqual(0);
  const landed = frames.findIndex((f) => f.content?.includes('plan.md content'));
  expect(landed).toBeGreaterThan(first);
  for (const f of frames.slice(first, landed)) expect(f.content, `content at ${f.t}ms`).toContain('notes.md content');
  expect(frames.slice(first, landed).filter((f) => f.busy).length, 'busy frames while plan.md is read').toBeGreaterThan(10);
  expect(frames[landed].busy).toBe(false);
});

const NOTICE_RECORDER = `
  const w = window;
  w.__nf = [];
  w.__nstop = false;
  const t0 = performance.now();
  const tick = () => {
    const el = document.querySelector('[data-pane-kind="file"] .file-disk-notice');
    if (el) { const cs = getComputedStyle(el); w.__nf.push({ t: performance.now() - t0, opacity: Number(cs.opacity), bg: cs.backgroundColor }); }
    if (!w.__nstop) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
`;
type NoticeFrame = { t: number; opacity: number; bg: string };
const readNoticeFrames = (page: Page) => page.evaluate((): NoticeFrame[] => {
  const w = window as unknown as { __nf: NoticeFrame[]; __nstop: boolean };
  w.__nstop = true;
  return w.__nf;
});
const isClear = (bg: string) => bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent';

/** Opens notes.md, starts recording the notice, and pushes the change on disk. */
async function arriveNotice(page: Page) {
  const { link, pane, pushDiskChange } = await bootWithFileLink(page, async (route) => fulfil(route, '# Version ONE', 1));
  await link.click();
  await expect(pane.getByText('Version ONE')).toBeVisible({ timeout: 5_000 });
  await expect(pane.getByText('● Changed on disk · refresh')).toHaveCount(0);
  await page.evaluate(NOTICE_RECORDER);
  await pushDiskChange();
  const badge = pane.getByText('● Changed on disk · refresh');
  await expect(badge).toBeVisible({ timeout: 5_000 });
  await expect(badge).toHaveAttribute('data-fresh', /.*/);
  return { pane, badge };
}

test('the disk notice fades in with one wash when it arrives beside the path', async ({ page }) => {
  const { pane, badge } = await arriveNotice(page);
  // Both animations run on the notice: the brief fade and the slow wash, once each.
  const running = await badge.evaluate((el) => el.getAnimations().map((a) => ({ name: (a as CSSAnimation).animationName, iterations: (a.effect as KeyframeEffect).getTiming().iterations })));
  expect(running.map((a) => a.name).sort()).toEqual(['fadeIn', 'pane-entrance-bg']);
  expect(running.every((a) => a.iterations === 1), 'one wash, no loop').toBe(true);
  // The fade keeps its fill, so it stays listed once finished: count what still runs.
  await expect.poll(() => badge.evaluate((el) => el.getAnimations().filter((a) => a.playState === 'running').length), { timeout: 3_000 }).toBe(0);
  const frames = await readNoticeFrames(page);
  expect(frames.some((f) => f.opacity < 0.9), 'a frame of the fade').toBe(true);
  expect(frames.at(-1)!.opacity).toBe(1);
  expect(frames.filter((f) => !isClear(f.bg)).length, 'frames of the wash').toBeGreaterThan(3);
  expect(isClear(frames.at(-1)!.bg), 'the wash gone').toBe(true);
  // The path still stands beside it, shrunk, not pushed off.
  await expect(pane.locator('[title="notes.md"]').first()).toBeVisible();
  // Refresh clears it and the content is re-read in place.
  await badge.click();
  await expect(pane.getByText('● Changed on disk · refresh')).toHaveCount(0);
  await expect(pane.getByText('Version ONE')).toBeVisible();
});

test('under reduced motion the disk notice stands still: no fade, no wash', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { badge } = await arriveNotice(page);
  await page.waitForTimeout(150);
  const frames = await readNoticeFrames(page);
  expect(frames.length).toBeGreaterThan(3);
  // The catch-all cuts both animations to 0.01ms: past the frame they start in, nothing fades or washes.
  const settledFrom = frames[0].t + 20;
  expect(frames.filter((f) => f.t > settledFrom && (f.opacity < 1 || !isClear(f.bg))), 'frames of a fade or wash').toEqual([]);
  expect(await badge.evaluate((el) => el.getAnimations().filter((a) => a.playState === 'running').length)).toBe(0);
});
