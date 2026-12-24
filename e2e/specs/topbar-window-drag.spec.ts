import { expect, test, type Page } from '@playwright/test';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';

// Electron 45 (Chromium 156) inherits -webkit-app-region, so every box in the
// topbar is a drag or no-drag box, and Electron applies them in tree order:
// the last box under a point decides. Browser clicks bypass that native hit
// test, so this models it from computed styles and layout.
function regionAt(page: Page, x: number, y: number) {
  return page.evaluate(([px, py]) => {
    let region: string | null = null;
    const walk = (el: Element, inherited: string | null) => {
      const own = getComputedStyle(el).getPropertyValue('-webkit-app-region').trim();
      const current = own === 'drag' || own === 'no-drag' ? own : inherited;
      for (const r of el.getClientRects()) {
        if (current && px >= r.left && px < r.right && py >= r.top && py < r.bottom) region = current;
      }
      for (const child of el.children) walk(child, current);
    };
    walk(document.querySelector('.terminal-topbar')!, null);
    return region;
  }, [x, y] as const);
}

async function zone1Buttons(page: Page) {
  const boxes = [];
  for (const button of await page.locator('.terminal-topbar-controls button').all()) boxes.push((await button.boundingBox())!);
  return boxes;
}

test('the topbar over the sidebar drags the window everywhere but its buttons', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installMockApi(page);
  // The desktop layout: traffic-light pad instead of the browser's brand.
  await page.addInitScript(() => {
    (window as unknown as { electron: object }).electron = {
      chooseFolder: async () => ({ canceled: true }),
      saveMarkdown: async () => ({ canceled: true }),
    };
  });
  await bootWithWorkspace(page);
  const sidebar = page.locator('.terminal-topbar-sidebar-spacer');
  const y = 22;

  for (const state of ['open', 'closed'] as const) {
    if (state === 'closed') {
      await page.getByRole('button', { name: 'Collapse sidebar' }).click();
      await expect(page.getByRole('button', { name: 'Open sidebar' })).toBeVisible();
    }
    // Zone 2 slides under Zone 1 only once the sidebar's width transition ends.
    await expect.poll(() => sidebar.evaluate(el => el.getAnimations().length)).toBe(0);
    const buttons = await zone1Buttons(page);
    // Toggle, back, forward and Search; New thread joins them only with the
    // sidebar closed (open, it ends the sidebar's view tabs row).
    expect(buttons.length, state).toBe(state === 'open' ? 4 : 5);
    for (const b of buttons) expect(await regionAt(page, b.x + b.width / 2, b.y + b.height / 2), `${state} button`).toBe('no-drag');
    const last = buttons[buttons.length - 1];
    // The traffic lights' strip and the space past Search.
    expect(await regionAt(page, 40, y), `${state} traffic lights`).toBe('drag');
    expect(await regionAt(page, last.x + last.width + 6, y), `${state} past Search`).toBe('drag');
    if (state === 'open') {
      const edge = (await sidebar.boundingBox())!;
      expect(await regionAt(page, edge.x + edge.width - 4, y), 'sidebar edge').toBe('drag');
    }
  }

  await page.getByRole('button', { name: 'Open sidebar' }).click();
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
});
