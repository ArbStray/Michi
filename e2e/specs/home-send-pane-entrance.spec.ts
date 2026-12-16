import { expect, test, type Page } from '@playwright/test';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';

// Home's first send opens the Dashboard with the pane it made, and that pane's
// content fades in once (paneEntrance: opacity 0 to 1 over 120 ms on EASE.out,
// in place; owner, 2026-12-08). Every other way onto the Dashboard shows its
// panes settled (TR-20; owner's choice of 2026-11-30, design-ba/g4 #sec-send,
// 改后 a).

interface Frame { t: number; opacity: number | null; y: number; wrapper: number; focused: boolean }

async function record(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__frames = [];
    w.__stop = false;
    const t0 = performance.now();
    const tick = () => {
      const surface = document.querySelector<HTMLElement>('.terminal-dashboard .pane-entry-surface');
      const style = surface ? getComputedStyle(surface) : null;
      const focused = !!document.activeElement?.closest('.terminal-dashboard [contenteditable="true"]');
      w.__frames.push({
        t: performance.now() - t0, opacity: style ? Number(style.opacity) : null,
        y: style ? new DOMMatrixReadOnly(style.transform).f : 0,
        // The pane's wrapper, which holds its background: never part of the fade.
        wrapper: surface ? Number(getComputedStyle(surface.parentElement!).opacity) : 1,
        focused,
      });
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return () => page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__stop = true;
    return w.__frames;
  });
}

async function sendFromHome(page: Page, text: string) {
  await page.locator(COMPOSER_EDITOR).first().fill(text);
  const read = await record(page);
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect(page.locator('.terminal-dashboard .pane-entry-surface')).toBeVisible();
  await page.waitForTimeout(600);
  return (await read()).filter((frame) => frame.opacity !== null);
}

test.use({ viewport: { width: 1440, height: 900 } });

test('the pane a Home send made fades its content in once; the same pane opened again at once shows settled', async ({ page }) => {
  await installMockApi(page);
  await bootWithWorkspace(page, 'Home send entrance');
  const frames = await sendFromHome(page, 'Plan the release checklist');
  const opacities = frames.map((frame) => frame.opacity!);
  expect(opacities[0], 'starts clear').toBeLessThan(0.5);
  expect(opacities.filter((opacity) => opacity > 0.02 && opacity < 0.98).length, 'frames between').toBeGreaterThanOrEqual(1);
  expect(opacities.at(-1)).toBe(1);
  // In place, inside a wrapper that is opaque throughout.
  expect(frames.every((frame) => frame.y === 0 && frame.wrapper === 1)).toBe(true);
  // The fade does not hold focus back: the composer takes it as soon after the
  // pane appears as it does with no entrance (210–320 ms on dev, 2026-11-30).
  const shownAt = frames[0].t;
  const focusedAt = frames.find((frame) => frame.focused)?.t;
  expect(focusedAt, 'the new pane\'s composer takes focus').toBeDefined();
  expect(focusedAt! - shownAt).toBeLessThan(400);

  // Going Home and opening the same thread again at once shows it settled: only the send marks a pane.
  const nodeId = await page.locator('.terminal-dashboard > [data-node-id]').first().getAttribute('data-node-id');
  // The shortcut is not taken while typing in the composer.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('ControlOrMeta+Shift+H');
  await expect(page.locator('.terminal-dashboard')).toHaveCount(0);
  const read = await record(page);
  await page.locator(`[data-sidebar-row="${nodeId}"]`).first().click();
  await expect(page.locator('.terminal-dashboard .pane-entry-surface')).toBeVisible();
  await page.waitForTimeout(400);
  const again = (await read()).filter((frame) => frame.opacity !== null).map((frame) => frame.opacity);
  expect([...new Set(again)], 'no fade on a plain switch').toEqual([1]);
});

test('under reduced motion the pane a Home send made shows its content at once: no fade', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await installMockApi(page);
  await bootWithWorkspace(page, 'Home send reduced');
  const frames = await sendFromHome(page, 'Plan the release checklist');
  const opacities = frames.map((frame) => frame.opacity!);
  expect(opacities.filter((opacity) => opacity > 0 && opacity < 1), 'no frame of a fade').toEqual([]);
  expect(opacities.at(-1)).toBe(1);
  expect(frames.every((frame) => frame.y === 0 && frame.wrapper === 1)).toBe(true);
});
