import { expect, test, type Locator } from '@playwright/test';
import { bootBots, createBotsMock, openBots } from '../fixtures/botsFixtures';

/**
 * The shell's Needs you notice in the Bots area: it holds only the waits the
 * window does not show, and it leaves Bot mode's controls usable. On a
 * desktop it sits left of the right panel and below the caption row; on a
 * phone, below the page's top row.
 */

const box = async (locator: Locator) => {
  const found = await locator.boundingBox();
  if (!found) throw new Error('not laid out');
  return { left: found.x, right: found.x + found.width, top: found.y, bottom: found.y + found.height };
};

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('the notice clears the panel and the captions, leaves out the task on screen and returns it on Back', async ({ page }) => {
    await bootBots(page, createBotsMock({ approval: true }));
    await openBots(page);
    // Publish review waits for an approval and is not on screen: the notice holds it.
    const notice = page.getByRole('region', { name: 'Needs you queue' });
    await expect(notice).toContainText('Publish review');
    const main = page.getByRole('region', { name: 'Main chat', exact: true });
    // Once it has slid in: left of the panel, below the main chat's caption.
    const clearOf = async (panel: Locator) => {
      const edge = (await box(panel)).left;
      await expect.poll(async () => (await box(notice)).right).toBeLessThanOrEqual(edge);
      expect((await box(notice)).top).toBeGreaterThanOrEqual((await box(main.locator('header').first())).bottom);
    };
    await clearOf(page.locator('[data-bot-panel="tasks"]'));

    // Another task in the panel, which is wider: its head and Back take the click.
    await page.locator('.bot-task-row').filter({ hasText: 'Fix phone keyboard' }).click();
    const task = page.locator('[data-bot-panel="task"]');
    await expect(task).toBeVisible();
    await expect(notice).toContainText('Publish review');
    await clearOf(task);
    await task.getByRole('button', { name: 'Tasks', exact: true }).click();
    await expect(page.locator('[data-bot-panel="tasks"]')).toBeVisible();

    // The waiting task itself on screen: its own card asks, the notice does not repeat it.
    await page.locator('.bot-task-row').filter({ hasText: 'Publish review' }).click();
    await expect(page.getByRole('group', { name: 'Permission request', exact: true })).toHaveCount(1);
    await expect(notice).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Allow once', exact: true })).toHaveCount(1);

    // Back to Tasks: the request is no longer in front of the user, so the notice has it again.
    await page.locator('[data-bot-panel="task"]').getByRole('button', { name: 'Tasks', exact: true }).click();
    await expect(notice).toContainText('Publish review');
    await clearOf(page.locator('[data-bot-panel="tasks"]'));

    // The panel closed: the notice is back at the window's edge, below the caption and its Tasks button.
    await page.locator('[data-bot-panel="tasks"]').getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.locator('[data-bot-panel]')).toHaveCount(0);
    const tasks = main.getByRole('button', { name: 'Tasks', exact: true });
    await expect.poll(async () => (await box(notice)).right).toBe(1440);
    expect((await box(notice)).top).toBeGreaterThanOrEqual((await box(tasks)).bottom);
    await tasks.click();
    await expect(page.locator('[data-bot-panel="tasks"]')).toBeVisible();
  });
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the notice leaves the caption’s Tasks button usable', async ({ page }) => {
    await bootBots(page, createBotsMock({ approval: true }));
    const bots = page.getByRole('navigation', { name: 'Areas' }).locator('[data-area="bots"]');
    if (!(await bots.isVisible())) await page.getByRole('button', { name: 'Open sidebar', exact: true }).click();
    await bots.click();
    await page.locator('aside.terminal-sidebar [data-bot-row="builder"]').click();
    const main = page.locator('[data-bot-page="chat"]');
    await expect(main).toHaveAttribute('data-shown', 'true');
    const notice = page.getByRole('region', { name: 'Needs you queue' });
    await expect(notice).toContainText('Publish review');
    const tasks = main.getByRole('button', { name: 'Tasks', exact: true });
    expect((await box(notice)).top).toBeGreaterThanOrEqual((await box(tasks)).bottom);
    await tasks.tap();
    const list = page.locator('[data-bot-page="tasks"]');
    await expect(list).toHaveAttribute('data-shown', 'true');
    expect((await box(notice)).top).toBeGreaterThanOrEqual((await box(list.locator('header').first())).bottom);
  });
});
