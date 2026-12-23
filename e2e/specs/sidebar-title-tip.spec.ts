import { expect, test } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';

test('only a clipped sidebar title shows its full text, beside the sidebar, for hover and keyboard', async ({ page }) => {
  const title = 'Compare the quarterly forecast with the previous planning assumptions. '.repeat(3).trim();
  await page.setViewportSize({ width: 1440, height: 900 });
  await installMockApi(page, { workspaces: [{
    workspace: { id: 'titles', name: 'Planning', active_tree_id: 'short-tree', created_at: 1 },
    trees: [
      { id: 'long-tree', workspace_id: 'titles', root_node_id: 'long', name: title, created_at: 1, last_active_at: 2 },
      { id: 'short-tree', workspace_id: 'titles', root_node_id: 'short', name: 'Notes', created_at: 1, last_active_at: 1 },
    ],
    nodes: [
      { id: 'long', workspace_id: 'titles', tree_id: 'long-tree', kind: 'chat', title, status: 'idle', created_at: 1 },
      { id: 'short', workspace_id: 'titles', tree_id: 'short-tree', kind: 'chat', title: 'Notes', status: 'idle', created_at: 1 },
    ],
    edges: [], contexts: [], messages: [],
  }] });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({
    onboardingCompletedAt: 1, sidebarView: 'structure', sidebarCollapsed: false,
    sidebarExpanded: { workspaces: { titles: true }, threads: {}, branches: {} },
  })));
  await page.goto('/');
  const sidebar = page.locator('.terminal-sidebar');
  const row = sidebar.locator('[data-sidebar-row="long"]');
  const label = row.locator('.sb-row-title');
  await expect.poll(() => label.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  await page.evaluate(() => document.fonts.ready);
  await label.hover();
  const tip = page.getByRole('tooltip');
  await expect(tip).toHaveText(title);
  const sidebarBox = (await sidebar.boundingBox())!;
  const tipBox = (await tip.boundingBox())!;
  const actionsBox = (await row.getByRole('button', { name: `Actions for ${title}` }).boundingBox())!;
  expect(tipBox.x).toBeGreaterThanOrEqual(sidebarBox.x + sidebarBox.width);
  expect(tipBox.x).toBeGreaterThanOrEqual(actionsBox.x + actionsBox.width);

  await page.mouse.move(1400, 890);
  await expect(tip).toHaveCount(0);
  await page.keyboard.press('Tab');
  await row.focus();
  await expect(tip).toHaveText(title);
  await page.keyboard.press('Escape');
  await expect(tip).toHaveCount(0);
  const short = sidebar.locator('[data-sidebar-row="short"] .sb-row-title');
  await short.hover();
  await page.waitForTimeout(650);
  await expect(tip).toHaveCount(0);
});
