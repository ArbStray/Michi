import { expect, test } from '@playwright/test';
import { BOTS_WORKSPACE, bootBots, createBotsMock, openBots } from '../fixtures/botsFixtures';
import { createPanePresenceMockController } from '../fixtures/mockApi';
import { paletteRow } from '../fixtures/shell';

test.use({ viewport: { width: 1440, height: 900 }, timezoneId: 'UTC' });

test('Bots off has neither a rail entry nor a command', async ({ page }) => {
  const mock = createBotsMock();
  await bootBots(page, mock, false);
  await expect(page.locator('[data-area="bots"]')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('textbox').fill('Bots');
  await expect(paletteRow(page, 'Bots')).toHaveCount(0);
  expect(mock.requests.filter((req) => req.path === '/bots')).toEqual([]);
});

test('Bots on opens from the rail and always lists Michi first', async ({ page }) => {
  await bootBots(page, createBotsMock());
  await page.getByRole('navigation', { name: 'Areas' }).getByRole('button', { name: 'Bots', exact: true }).click();
  await expect(page.locator('[data-bot-row]')).toHaveCount(3);
  await expect(page.locator('[data-bot-row]').first()).toHaveAttribute('data-bot-row', 'michi');
  await expect(page.getByRole('region', { name: 'Main chat', exact: true })).toContainText('Michi main chat history stays here.');
  await expect(page.locator('.bot-list')).not.toContainText('Recent');
});

test('a running Bot’s ring stays inside its list row', async ({ page }) => {
  // Still, so its box is the ring's own and not the spin's rotated square.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await bootBots(page, createBotsMock());
  await openBots(page);
  const row = page.locator('[data-bot-row="builder"]');
  const ring = row.locator('.bot-avatar__ring');
  await expect(ring).toBeVisible();
  const [r, b] = await Promise.all([ring.boundingBox(), row.boundingBox()]);
  if (!r || !b) throw new Error('no layout');
  expect(r.x).toBeGreaterThanOrEqual(b.x);
  expect(r.y).toBeGreaterThanOrEqual(b.y);
  expect(r.y + r.height).toBeLessThanOrEqual(b.y + b.height);
});

test('Bot mode puts times between message groups; ordinary panes keep times in their action rows', async ({ page }) => {
  await bootBots(page, createBotsMock());
  await openBots(page);
  const main = page.getByRole('region', { name: 'Main chat', exact: true });
  await expect(main.locator('.t-message-time')).toHaveText(['12/17 09:00', '12/17 09:15']);
  await expect(main.locator('.t-msg-meta, .t-answer-meta__part')).toHaveCount(0);
  await expect(main.locator('[data-message-action="copy"]')).toHaveCount(2);
  await page.getByRole('navigation', { name: 'Areas' }).locator('[data-area="conversations"]').click();
  await page.locator('aside.terminal-sidebar').getByText('Ordinary conversation', { exact: true }).first().click();
  const ordinary = page.locator('[data-node-id="ordinary"]');
  await expect(ordinary.locator('[data-msg-id="ordinary-answer"] .t-answer-meta__part')).toHaveText(/\d{2}:\d{2}/);
  await expect(ordinary.locator('[data-msg-id="ordinary-user"] .t-msg-meta')).toHaveText(/\d{2}:\d{2}/);
  await expect(ordinary.locator('.t-message-time')).toHaveCount(0);
});

test('command palette finds a Bot main chat and a task session and opens each in Bot mode', async ({ page }) => {
  const mock = createBotsMock();
  await bootBots(page, mock);
  await openBots(page);
  for (const title of ['Reviewer main chat', 'Fix phone keyboard']) {
    await page.keyboard.press('ControlOrMeta+k');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await palette.getByRole('textbox').fill(title);
    await palette.getByRole('listitem').filter({ hasText: title }).first().click();
    await expect(palette).toHaveCount(0);
    await expect(page.locator('.bot-mode')).toBeVisible();
    if (title === 'Reviewer main chat') {
      await expect(page.locator('[data-bot-row="reviewer"]')).toHaveAttribute('aria-current', 'true');
      await expect(page.getByRole('region', { name: 'Main chat', exact: true })).toContainText('Reviewer main chat history stays here.');
    } else {
      await expect(page.getByRole('region', { name: title, exact: true })).toBeVisible();
      await expect(page.getByRole('region', { name: 'Main chat', exact: true })).toContainText('Reviewer main chat history stays here.');
    }
  }
});

test('from outside Bots, the command palette opens a task’s branch and a main chat’s branch in the Bots area, never as a Dashboard pane', async ({ page }) => {
  await bootBots(page, createBotsMock());
  for (const title of ['Bot-only branch', 'Main chat branch']) {
    await page.getByRole('navigation', { name: 'Areas' }).locator('[data-area="conversations"]').click();
    await expect(page.locator('.bot-mode')).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+k');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await palette.getByRole('textbox').fill(title);
    await palette.getByRole('listitem').filter({ hasText: title }).first().click();
    await expect(palette).toHaveCount(0);
    const panel = page.locator('[data-bot-panel="branch"]');
    await expect(panel.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(panel).toContainText(`${title} history stays here.`);
    // The branch's Bot hosts it: its main chat is beside it, not replaced.
    await expect(page.locator('[data-bot-row="builder"]')).toHaveAttribute('aria-current', 'true');
    await expect(page.getByRole('region', { name: 'Main chat', exact: true })).toContainText('Builder main chat history stays here.');
  }
  await page.getByRole('navigation', { name: 'Areas' }).locator('[data-area="conversations"]').click();
  await expect(page.locator('[data-node-id="bot-branch"], [data-node-id="bot-main-branch"]')).toHaveCount(0);
});

test('Bot roots, task sessions and branches stay out of ordinary sidebar, Recent and attention marks', async ({ page }) => {
  const mock = createBotsMock({ approval: true });
  await bootBots(page, mock);
  await openBots(page);
  await page.locator('.bot-task-row').filter({ hasText: 'Publish review' }).click();
  await expect(page.getByRole('group', { name: 'Permission request', exact: true })).toBeVisible();
  await page.getByRole('navigation', { name: 'Areas' }).locator('[data-area="conversations"]').click();
  const sidebar = page.locator('aside.terminal-sidebar');
  await expect(sidebar.getByText('Ordinary conversation', { exact: true }).first()).toBeVisible();
  for (const title of ['Builder main chat', 'Michi main chat', 'Publish review', 'Fix phone keyboard', 'Bot-only branch', 'Main chat branch']) {
    await expect(sidebar.getByText(title, { exact: true })).toHaveCount(0);
  }
  await expect(sidebar.locator('.sb-unread-dot:not([data-unread="none"])')).toHaveCount(0);
  await expect(sidebar.locator('[data-attn="waiting"]')).toHaveCount(0);
  const workspace = sidebar.getByRole('button', { name: 'Bot acceptance', exact: true });
  await workspace.click();
  await expect(workspace).toHaveAttribute('aria-expanded', 'false');
  await expect(sidebar.locator('.sb-unread-dot:not([data-unread="none"]), [data-attn="waiting"]')).toHaveCount(0);
  await expect(workspace).toHaveAccessibleName('Bot acceptance');
  await expect(sidebar.getByRole('tab', { name: 'Recent', exact: true })).toBeVisible();
  await sidebar.getByRole('tab', { name: 'Recent', exact: true }).click();
  await expect(sidebar.getByText('Ordinary conversation', { exact: true }).first()).toBeVisible();
  await expect(sidebar.locator('[data-sidebar-row]')).toHaveCount(1);
  await expect(sidebar.locator('.sb-unread-dot:not([data-unread="none"])')).toHaveCount(0);
  await expect(sidebar.locator('[data-attn="waiting"]')).toHaveCount(0);
  await expect(sidebar).not.toContainText('Unread');
  await expect(sidebar).not.toContainText('Needs you');
  await expect(page.locator('[data-area="conversations"]')).toHaveAccessibleName('Conversations');
});

test('a conversation Bot mode shows is reported to the backend as visible, and leaves with the Bots area', async ({ page }) => {
  const mock = createBotsMock();
  const presence = createPanePresenceMockController();
  await mock.install(page, true, { custom: (route) => presence.handle(route) });
  await page.goto('/');
  await expect(page.locator('.home-page')).toBeVisible();
  /** What this window's leases of the Bots' workspace hold of the Bots' conversations: every open view, and the visible ones. */
  const reported = () => {
    const leases = presence.liveLeases().filter((lease) => lease.workspaceId === BOTS_WORKSPACE);
    const ofBots = (paneIds: string[]) => paneIds.filter((paneId) => paneId !== 'node:ordinary').sort();
    return { open: ofBots(leases.flatMap((lease) => lease.paneIds)), visible: ofBots(leases.flatMap((lease) => lease.visiblePaneIds)) };
  };
  await openBots(page);
  await expect(page.getByRole('region', { name: 'Main chat', exact: true })).toContainText('Builder main chat history stays here.');
  await expect.poll(reported).toEqual({ open: ['node:builder-main'], visible: ['node:builder-main'] });

  // A task's session in the panel is on screen beside the main chat.
  await page.locator('.bot-task-row').filter({ hasText: 'Fix phone keyboard' }).click();
  await expect(page.locator('[data-bot-panel="task"]')).toBeVisible();
  const both = ['node:builder-main', 'node:session-running'];
  await expect.poll(reported).toEqual({ open: both, visible: both });

  // Another area: Bot mode unmounts, and the server no longer hears of its conversations.
  await page.getByRole('navigation', { name: 'Areas' }).locator('[data-area="conversations"]').click();
  await expect(page.locator('.bot-mode')).toHaveCount(0);
  await expect.poll(reported).toEqual({ open: [], visible: [] });
});
