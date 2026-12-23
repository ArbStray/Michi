import { test, expect, type Page } from '@playwright/test';
import { installMockApi, bootWithWorkspace } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';

/**
 * A viewer that shows an in-flow thing larger grows out of it and goes back
 * into it (motion.md MO-10, transitions.md TR-01). The checks hold every
 * animation at its first or last frame and compare boxes: the moving thing
 * must start and end exactly where the thing on the page is.
 */

const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#3a6"/><rect x="40" y="40" width="200" height="120" fill="#fd5"/></svg>';

type Rect = { x: number; y: number; width: number; height: number };

function expectSameBox(actual: Rect, expected: Rect) {
  for (const key of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(actual[key] - expected[key]), key).toBeLessThan(1.5);
}

async function showImage(page: Page, prefs: Record<string, unknown> = {}) {
  await installMockApi(page, {
    streamEvents: [
      { event: 'image', data: { path: '.attachments/shot.svg', mimeType: 'image/svg+xml', size: PICTURE.length, width: 640, height: 400 } },
      { event: 'chunk', data: { text: 'Here is the screenshot.' } },
      { event: 'done', data: { stopReason: 'end_turn' } },
    ],
    custom: async (route) => {
      if (!new URL(route.request().url()).pathname.endsWith('/shot.svg')) return false;
      await route.fulfill({ status: 200, contentType: 'image/svg+xml', body: PICTURE });
      return true;
    },
  });
  await page.addInitScript((p) => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, ...p })), prefs);
  await bootWithWorkspace(page, 'Zoom');
  await page.locator(COMPOSER_EDITOR).first().fill('Show the screenshot');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect(page.getByText('Here is the screenshot.')).toBeVisible();
  const thumb = page.locator('.t-image-frame img');
  await expect.poll(() => thumb.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(640);
  return thumb;
}

/** Holds every running animation at its start (0) or its end (1). */
function holdAt(page: Page, at: 0 | 1) {
  return page.evaluate((end) => {
    // Scroll-driven animations have no clock to hold.
    for (const a of document.getAnimations().filter((x) => x.timeline === document.timeline)) {
      a.pause();
      const t = a.effect?.getComputedTiming();
      a.currentTime = end ? Number(t?.endTime ?? 0) - 0.001 : 0;
    }
  }, at);
}

/** The way in starts once the viewer's picture has decoded. */
const travelling = (page: Page) => expect.poll(() => page.evaluate(() =>
  document.querySelector('[role="dialog"] .lightbox-image')?.getAnimations().length ?? 0)).toBeGreaterThan(0);

const boxOf = (page: Page, selector: string) => page.evaluate((s) => {
  const r = document.querySelector(s)!.getBoundingClientRect();
  return { x: r.x, y: r.y, width: r.width, height: r.height };
}, selector);

test('a transcript image grows out of its thumbnail and goes back into it', async ({ page }) => {
  const thumb = await showImage(page);
  const from = (await thumb.boundingBox())!;

  await thumb.click();
  await travelling(page);
  await holdAt(page, 0);
  expectSameBox(await boxOf(page, '[role="dialog"] .lightbox-image'), from);
  // Drawn from the first frame: the viewer is not held invisible.
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('[role="dialog"]')!).opacity)).toBe('1');
  // One picture: the thumbnail hides while the viewer shows it.
  expect(await thumb.evaluate((img) => img.style.visibility)).toBe('hidden');
  await page.evaluate(() => document.getAnimations().forEach((a) => a.finish()));

  await page.getByRole('button', { name: 'Close image viewer' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await holdAt(page, 1);
  expectSameBox(await boxOf(page, '.lightbox[aria-hidden="true"] .lightbox-image'), from);
  await page.evaluate(() => document.getAnimations().forEach((a) => a.finish()));
  await expect(page.locator('.lightbox')).toHaveCount(0);
  expect(await thumb.evaluate((img) => img.style.visibility)).toBe('');
});

test('an attached picture fills its square, cropped about the centre, and the viewer grows out of the square', async ({ page }) => {
  await installMockApi(page, { streamEvents: [
    { event: 'chunk', data: { text: 'It is a chart.' } },
    { event: 'done', data: { stopReason: 'end_turn' } },
  ], custom: async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/api/, '');
    if (path === '/uploads/web-cwd') { await route.fulfill({ json: { cwd: '/mock' } }); return true; }
    if (path === '/workspaces/import-file') {
      const name = route.request().postDataJSON().originalName;
      await route.fulfill({ json: { name, displayName: name, filePath: `.attachments/${name}`, size: 1 } });
      return true;
    }
    if (!path.startsWith('/files/')) return false;
    await route.fulfill({ contentType: 'image/svg+xml', body: PICTURE });
    return true;
  } });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1 })));
  await bootWithWorkspace(page, 'Zoom');
  const editor = page.locator(COMPOSER_EDITOR).first();
  await editor.evaluate((el) => {
    (el as HTMLElement).focus();
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'shot.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  /** The picture's box, once it has loaded (640 by 400). */
  const pictureIn = async (crop: string) => {
    await expect.poll(() => page.locator(`${crop} img`).evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(640);
    return boxOf(page, `${crop} img`);
  };
  const pending = '.t-att-pending-item .cover-crop';
  const small = await pictureIn(pending);
  const tray = await boxOf(page, pending);
  expect([tray.width, tray.height]).toEqual([64, 64]);
  expectSameBox(small, { x: tray.x - 19.2, y: tray.y, width: 102.4, height: 64 });

  await editor.pressSequentially('What is this?');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect(page.getByText('It is a chart.')).toBeVisible();
  const crop = '[data-testid="attachment-thumb"] .cover-crop';
  const picture = await pictureIn(crop);
  const square = await boxOf(page, crop);
  expect([square.width, square.height]).toEqual([160, 160]);
  expectSameBox(picture, { x: square.x - 48, y: square.y, width: 256, height: 160 });

  await page.getByTestId('attachment-thumb').click();
  await page.waitForFunction(() => {
    const travel = document.querySelector('[role="dialog"] .lightbox-image')?.getAnimations() ?? [];
    for (const a of travel) { a.pause(); a.currentTime = 0; }
    return travel.length > 0;
  });
  // The viewer's picture starts at the size of the thumbnail's, clipped to the square.
  const start = await boxOf(page, '[role="dialog"] .lightbox-image');
  expectSameBox(start, { ...picture, y: start.y });
  expect(await page.locator('[role="dialog"] .lightbox-image').evaluate((el) => getComputedStyle(el).clipPath)).toBe('inset(0px 120px)');
  expect(await page.locator(crop).evaluate((el: HTMLElement) => el.style.visibility)).toBe('hidden');
});

test('closed half way in, the image turns back from where it is', async ({ page }) => {
  const thumb = await showImage(page);
  const from = (await thumb.boundingBox())!;
  await thumb.click();
  await travelling(page);
  const mid = await page.evaluate(() => {
    const img = document.querySelector<HTMLElement>('[role="dialog"] .lightbox-image')!;
    for (const a of img.getAnimations()) { a.pause(); a.currentTime = Number(a.effect?.getComputedTiming().duration) / 2; }
    return img.getBoundingClientRect().width;
  });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await holdAt(page, 0);
  // The way back starts at the size the way in had reached.
  expect(Math.abs((await boxOf(page, '.lightbox[aria-hidden="true"] .lightbox-image')).width - mid)).toBeLessThan(1.5);
  await holdAt(page, 1);
  expectSameBox(await boxOf(page, '.lightbox[aria-hidden="true"] .lightbox-image'), from);
});

test('under Reduce motion the image viewer fades and nothing travels', async ({ page }) => {
  const thumb = await showImage(page, { reduceMotion: true });
  await thumb.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  const travelling = await page.evaluate(() => document.getAnimations()
    .filter((a) => {
        const effect = a.effect as KeyframeEffect | null;
        return !!(effect?.target as Element | null)?.closest('.lightbox')
          && effect!.getKeyframes().some((k) => 'transform' in k || 'clipPath' in k);
      }).length);
  expect(travelling).toBe(0);
  expect(await thumb.evaluate((img) => img.style.visibility)).toBe('');
});

async function answerWith(page: Page, text: string) {
  await installMockApi(page, { streamEvents: [
    { event: 'chunk', data: { text } },
    { event: 'done', data: { stopReason: 'end_turn' } },
  ] });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1 })));
  await bootWithWorkspace(page, 'Zoom');
  await page.locator(COMPOSER_EDITOR).first().fill('Answer');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
}

/** The box a panel's `clip-path: inset(…)` leaves visible. */
const clippedBox = (page: Page) => page.evaluate(() => {
  const panel = document.querySelector<HTMLElement>('.ui-modal-panel[role="dialog"], .ui-modal-panel')!;
  const r = panel.getBoundingClientRect();
  const m = getComputedStyle(panel).clipPath.match(/inset\(([-\d.]+)px ([-\d.]+)px ([-\d.]+)px ([-\d.]+)px/);
  const [t, ri, b, l] = m ? m.slice(1).map(Number) : [0, 0, 0, 0];
  return { x: r.x + l, y: r.y + t, width: r.width - l - ri, height: r.height - t - b };
});

const panelTravelling = (page: Page) => expect.poll(() => page.evaluate(() =>
  document.querySelector('.ui-modal-panel')?.getAnimations().length ?? 0)).toBeGreaterThan(0);

test('a diagram opens full screen out of its block and goes back into it', async ({ page }) => {
  await answerWith(page, 'Flow.\n\n```mermaid\nflowchart LR\n  A[Open] --> B[Measure] --> C[Travel] --> D[Land]\n```');
  const scroll = page.locator('.michi-mermaid-scroll');
  const drawing = page.locator('.michi-mermaid-scroll .michi-mermaid-svg > svg');
  await expect(drawing).toBeVisible();
  const frame = (await scroll.boundingBox())!;
  const from = (await drawing.boundingBox())!;

  await page.locator('.michi-mermaid-block').hover();
  await page.getByRole('button', { name: 'View diagram fullscreen' }).click();
  await panelTravelling(page);
  await holdAt(page, 0);
  expectSameBox(await clippedBox(page), frame);
  expectSameBox(await boxOf(page, '.ui-modal-panel [data-zoom-content]'), from);
  expect(await drawing.evaluate((el) => el.style.visibility)).toBe('hidden');
  await page.evaluate(() => document.getAnimations().filter((a) => a.timeline === document.timeline).forEach((a) => a.finish()));

  await page.keyboard.press('Escape');
  await holdAt(page, 1);
  expectSameBox(await clippedBox(page), frame);
  expectSameBox(await boxOf(page, '.ui-modal-panel [data-zoom-content]'), from);
  await page.evaluate(() => document.getAnimations().filter((a) => a.timeline === document.timeline).forEach((a) => a.finish()));
  await expect(page.locator('.ui-modal-panel')).toHaveCount(0);
  expect(await drawing.evaluate((el) => el.style.visibility)).toBe('');
});

test('a table opens full screen out of its block, each cell starting where it was', async ({ page }) => {
  await answerWith(page, 'Entries.\n\n| Entry | After | Trigger |\n| --- | --- | --- |\n| Lightbox | grows | thumbnail |\n| Mermaid | grows | fullscreen |\n| Table | grows | fullscreen |');
  const table = page.locator('.michi-table-scroll table');
  await expect(table).toBeVisible();
  // The actions row opens inside the block, so the boxes are read with it open.
  await page.getByRole('button', { name: 'Table actions' }).click();
  const frame = (await page.locator('.michi-table-scroll').boundingBox())!;
  const cells = (root: string) => page.evaluate((r) => [...document.querySelectorAll(`${r} tr:not([data-michi-table-ui]) > :is(th, td)`)]
    .map((c) => { const b = c.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; }), root);
  const from = await cells('.michi-table-scroll table');
  await page.getByRole('button', { name: 'View table fullscreen' }).click();
  await panelTravelling(page);
  await holdAt(page, 0);
  expectSameBox(await clippedBox(page), frame);
  const start = await cells('.ui-modal-panel [data-zoom-content]');
  expect(start).toHaveLength(from.length);
  start.forEach((box, i) => {
    expect(Math.abs(box.x - from[i].x), `cell ${i} x`).toBeLessThan(1.5);
    expect(Math.abs(box.y - from[i].y), `cell ${i} y`).toBeLessThan(1.5);
  });
});

test('a diagram reopened on its way back opens again and keeps one drawing', async ({ page }) => {
  await answerWith(page, 'Flow.\n\n```mermaid\nflowchart LR\n  A[Open] --> B[Land]\n```');
  const drawing = page.locator('.michi-mermaid-scroll .michi-mermaid-svg > svg');
  await expect(drawing).toBeVisible();
  const open = page.getByRole('button', { name: 'View diagram fullscreen' });
  await page.locator('.michi-mermaid-block').hover();
  await open.click();
  await panelTravelling(page);
  await page.keyboard.press('Escape');
  await page.locator('.michi-mermaid-block').hover();
  await open.click({ force: true });
  await page.evaluate(() => document.getAnimations().filter((a) => a.timeline === document.timeline).forEach((a) => a.finish()));
  await expect(page.getByRole('dialog', { name: 'Diagram fullscreen' })).toBeVisible();
  await expect.poll(() => drawing.evaluate((el) => el.style.visibility)).toBe('hidden');
  await page.keyboard.press('Escape');
  await page.evaluate(() => document.getAnimations().filter((a) => a.timeline === document.timeline).forEach((a) => a.finish()));
  await expect(page.locator('.ui-modal-panel')).toHaveCount(0);
  await expect.poll(() => drawing.evaluate((el) => el.style.visibility)).toBe('');
});
