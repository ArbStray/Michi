import { expect, test, type Locator, type Page } from '@playwright/test';
import { BOTS_DATABASE, bootBots, createBotsMock } from '../fixtures/botsFixtures';
import { openArea } from '../fixtures/shell';

test.use({ viewport: { width: 1440, height: 900 } });

const column = (scope: Locator, name: string) => scope.getByRole('region', { name, exact: true });
const card = (scope: Locator, text: string) => scope.locator('.michi-card', { hasText: text });

/** A pointer drag past dnd-kit's 6px start, onto the middle of the target (as pages-task-board.spec.ts). */
async function drag(page: Page, from: Locator, to: Locator) {
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  if (!a || !b) throw new Error('Nothing to drag');
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 10, a.y + a.height / 2, { steps: 4 });
  await page.mouse.move(b.x + b.width / 2, b.y + Math.min(b.height / 2, 40), { steps: 12 });
  await page.mouse.up();
}

test('Pages keeps a Bot task\'s Status and Bot cell read-only while a person\'s task and the title stay editable', async ({ page }) => {
  const mock = createBotsMock();
  await bootBots(page, mock);
  await openArea(page, 'spaces');
  const sidebar = page.locator('.spaces-side');
  const link = sidebar.getByRole('button', { name: 'Bot task database', exact: true });
  if (!(await link.isVisible())) await sidebar.getByRole('button', { name: 'Expand Bot acceptance', exact: true }).click();
  await link.click();
  const database = page.locator(`[data-native-database][data-database-id="${BOTS_DATABASE}"]`);
  const edits = () => mock.pages.writes.filter((write) => write.path.endsWith('/edits')).map((write) => write.body.ops);

  // A Bot's card does not move to another column: its Status follows the task (owner 2026-12-18).
  const botCard = card(column(database, 'In progress'), 'Fix phone keyboard');
  await expect(botCard).toBeVisible();
  await drag(page, botCard, column(database, 'Waiting on you'));
  await expect(card(column(database, 'In progress'), 'Fix phone keyboard')).toBeVisible();
  expect(edits()).toEqual([]);

  // A person's card still moves.
  await drag(page, card(column(database, 'To do'), 'Human task'), column(database, 'In progress'));
  await expect(card(column(database, 'In progress'), 'Human task')).toBeVisible();
  await expect.poll(edits).toEqual([[{ op: 'row.update', id: 'human', values: { status: 'doing' }, expectRev: 3 }]]);

  // The Bot task's drawer: Status and Bot are not editable, and say who sets them; the title is.
  await botCard.locator('.michi-card__title').click();
  const drawer = page.getByRole('dialog', { name: 'Task' });
  await expect(drawer).toContainText('Set by Builder');
  await expect(drawer.getByRole('button', { name: 'Edit Status', exact: true })).toHaveCount(0);
  await expect(drawer.getByRole('button', { name: 'Edit Bot', exact: true })).toHaveCount(0);
  await drawer.getByRole('button', { name: 'Edit Task', exact: true }).click();
  const title = drawer.getByRole('textbox', { name: 'Edit Task', exact: true });
  await title.fill('Fix phone keyboard and focus');
  await title.press('Enter');
  await expect.poll(() => edits().at(-1)).toEqual([{ op: 'row.update', id: 'running', values: { task: 'Fix phone keyboard and focus' }, expectRev: 11 }]);
});
