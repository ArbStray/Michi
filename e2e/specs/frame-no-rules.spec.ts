import { expect, test, type Page } from '@playwright/test';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';

// The docked frame draws no rule between its regions or between panes: the
// rail, the sidebar, the top bar and the reading area meet by tone alone, and
// panes stand apart by a 4px gap of the frame (owner 2026-12-21).

test.use({ viewport: { width: 1440, height: 900 } });

/** Every rule the frame could draw: its pseudo-element segments and each pane's or caption's right border. */
function rules(page: Page) {
  return page.evaluate(() => {
    const pseudo = (selector: string, which: string) => {
      const el = document.querySelector(selector);
      return el ? getComputedStyle(el, which).content : 'none';
    };
    const borders = [...document.querySelectorAll('.terminal-pane, [data-pane-caption-fill], [data-pane-caption-id]')]
      .map(el => getComputedStyle(el).borderRightWidth).filter(width => width !== '0px');
    return {
      topbar: pseudo('.terminal-topbar-main', '::before'),
      body: pseudo('.terminal-body', '::before'),
      column: pseudo('.terminal-content-col', '::after'),
      borders,
    };
  });
}

test('neither Home nor the Dashboard draws a rule in the frame, and panes stand 4px apart', async ({ page }) => {
  await installMockApi(page);
  await bootWithWorkspace(page, 'Frame rules');
  await expect(page.locator('.terminal-topbar[data-page="home"]')).toBeVisible();
  expect(await rules(page)).toEqual({ topbar: 'none', body: 'none', column: 'none', borders: [] });

  await page.locator(COMPOSER_EDITOR).first().fill('Plan the release checklist');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect(page.locator('.terminal-topbar[data-page="dashboard"]')).toBeVisible();
  expect(await rules(page)).toEqual({ topbar: 'none', body: 'none', column: 'none', borders: [] });
  // Behind the caption fills the Dashboard's top bar shows the frame, as the gaps do.
  expect(await page.locator('.terminal-topbar-main').evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
  expect(await page.locator('.terminal-dashboard').evaluate(el => getComputedStyle(el).columnGap)).toBe('4px');
});

test('under macOS glass the Dashboard top bar behind the caption fills matches the opaque reading column', async ({ page }) => {
  // The reading column stays opaque over the material, so its gaps show --term-bg; the top bar's gaps must too.
  await installMockApi(page);
  await bootWithWorkspace(page, 'Frame glass');
  await page.locator(COMPOSER_EDITOR).first().fill('Plan the release checklist');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect(page.locator('.terminal-topbar[data-page="dashboard"]')).toBeVisible();
  // As the Electron preload does on macOS (electron/preload.ts).
  await page.evaluate(() => document.documentElement.setAttribute('data-vibrancy', 'on'));
  const [bar, column] = await page.evaluate(() => ['.terminal-topbar-main', '.terminal-content-col']
    .map(selector => getComputedStyle(document.querySelector(selector)!).backgroundColor));
  expect(column).not.toBe('rgba(0, 0, 0, 0)');
  expect(bar).toBe(column);
});
