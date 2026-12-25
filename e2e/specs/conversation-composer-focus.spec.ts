import { expect, test } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';

// Two threads; the first shows a branch beside it.
for (const width of [1440, 390]) {
  test(`opening a conversation puts the caret in its composer, except on a phone (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await installMockApi(page);
    await page.addInitScript(() => {
      if (localStorage.getItem('michi:v1:state')) return;
      localStorage.setItem('michi:migrated', '1');
      const titles: Record<string, string> = { alpha: 'Sample Alpha', beta: 'Sample Beta', gamma: 'Sample Gamma' };
      const ids = Object.keys(titles);
      const tree = (id: string, lastActiveAt: number) => ({ id: `${id}-tree`, rootNodeId: id, name: titles[id], createdAt: 1, lastActiveAt });
      localStorage.setItem('michi:v1:state', JSON.stringify({
        version: 6, activeProjectId: 'focus',
        nodes: Object.fromEntries(ids.map((id) => [id, {
          nodeId: id, projectId: 'focus', kind: 'chat', chatId: null, title: titles[id], status: 'idle', followUps: [],
          messages: [{ id: `${id}-user`, role: 'user', text: 'Sample request', toolCalls: [], createdAt: 1 }],
        }])),
        projects: [{ id: 'focus', name: 'Sample workspace', chatIds: ids,
          edges: [{ source: 'alpha', target: 'beta', kind: 'branch' }],
          trees: [tree('alpha', 2), tree('gamma', 1)], activeTreeId: 'gamma-tree', contexts: [], createdAt: 1 }],
      }));
      localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, paneWidthMode: 'half' }));
      sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'focus::alpha-tree': ['alpha', 'beta'] }));
      sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'focus::alpha-tree': 'alpha' }));
    });
    await page.goto('/');
    const composer = (id: string) => page.locator(`.terminal-dashboard > [data-node-id="${id}"] .terminal-composer [role="textbox"][contenteditable="true"]`);
    await openThreadFromSidebar(page, 'Sample Alpha');
    await expect(composer('alpha')).toBeVisible();
    if (width === 390) {
      await page.waitForTimeout(300);
      await expect(composer('alpha')).not.toBeFocused();
      return;
    }
    await expect(composer('alpha')).toBeFocused();
    await page.keyboard.type('Keep this draft');
    // The browser keeps Ctrl+Tab for itself: send the shell the key.
    const cycle = (shiftKey: boolean) => page.evaluate((shift) => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true, shiftKey: shift, bubbles: true, cancelable: true }));
    }, shiftKey);
    await cycle(false);
    await expect(composer('beta')).toBeFocused();
    await cycle(true);
    await expect(composer('alpha')).toBeFocused();
    await expect(composer('alpha')).toHaveText('Keep this draft');

    // A row reached with the keyboard keeps it, so the arrows go on from there.
    const row = page.locator('.terminal-sidebar [data-sidebar-row="gamma"]');
    await page.keyboard.press('Shift');
    await row.focus();
    await page.keyboard.press('Enter');
    await expect(composer('gamma')).toBeVisible();
    await page.waitForTimeout(300);
    await expect(row).toBeFocused();
  });
}
