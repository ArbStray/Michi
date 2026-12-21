import { expect, test, type Page } from '@playwright/test';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';

// The docked frame's vertical rule runs through the top bar too, so the
// rail/sidebar/reading-area junction is a cross on pages whose top bar paints
// its own surface (Home, Dashboard), not a tone step above a line.

test.use({ viewport: { width: 1440, height: 900 } });

async function segments(page: Page) {
  return page.evaluate(() => {
    const main = document.querySelector<HTMLElement>('.terminal-topbar-main')!;
    const col = document.querySelector<HTMLElement>('.terminal-content-col')!;
    const seg = (el: HTMLElement, pseudo: string) => {
      const style = getComputedStyle(el, pseudo);
      return { content: style.content, width: style.width, color: style.backgroundColor, left: el.getBoundingClientRect().left };
    };
    return { top: seg(main, '::before'), body: seg(col, '::after') };
  });
}

async function expectCross(page: Page) {
  const { top, body } = await segments(page);
  expect(top.content, 'the top bar draws its segment').not.toBe('none');
  expect(top.width).toBe('1px');
  expect(top.color).toBe(body.color);
  expect(top.left).toBe(body.left);
}

test('the frame rule crosses the top bar on Home and the Dashboard', async ({ page }) => {
  await installMockApi(page);
  await bootWithWorkspace(page, 'Frame cross');
  await expect(page.locator('.terminal-topbar[data-page="home"]')).toBeVisible();
  await expectCross(page);

  await page.locator(COMPOSER_EDITOR).first().fill('Plan the release checklist');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect(page.locator('.terminal-topbar[data-page="dashboard"]')).toBeVisible();
  await expectCross(page);
});
