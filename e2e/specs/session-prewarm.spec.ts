import { expect, test } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';

for (const width of [1440, 390]) {
  test(`the existing chat composer prewarms once on focus and typing at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    let prewarms = 0;
    let ensures = 0;
    await installMockApi(page, { custom: async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname.endsWith('/prewarm-session')) {
        prewarms++;
        expect(route.request().method()).toBe('POST');
        expect(pathname).toMatch(/\/nodes\/root\/prewarm-session$/);
        await route.fulfill({ json: { ok: true, prewarmed: true, reason: 'restored' } });
        return true;
      }
      if (pathname.endsWith('/ensure-session')) ensures++;
      return false;
    } });
    await page.addInitScript(() => {
      localStorage.clear();
      sessionStorage.clear();
      localStorage.setItem('michi:migrated', '1');
      localStorage.setItem('michi:v1:state', JSON.stringify({
        version: 6, activeProjectId: 'warm-ws',
        nodes: { root: {
          nodeId: 'root', title: 'Existing conversation', kind: 'chat', chatId: 'root',
          projectId: 'warm-ws', status: 'idle', followUps: [], messagesLoaded: true,
          messages: [{ id: 'q', role: 'user', text: 'Earlier question', toolCalls: [], createdAt: 1 },
            { id: 'a', role: 'assistant', text: 'Earlier answer', toolCalls: [], createdAt: 2 }],
        } },
        projects: [{
          id: 'warm-ws', name: 'Warm workspace', createdAt: 1, chatIds: ['root'], activeTreeId: 'tree',
          trees: [{ id: 'tree', rootNodeId: 'root', name: 'Existing conversation', createdAt: 1, lastActiveAt: 2 }],
          edges: [],
        }],
      }));
      localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: true, reduceMotion: true }));
      sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'warm-ws::tree': ['root'] }));
      sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'warm-ws::tree': 'root' }));
    });
    await page.goto('/');
    await openThreadFromSidebar(page, 'Existing conversation');
    const field = page.locator('.terminal-dashboard .terminal-composer [contenteditable="true"]');
    await expect(field).toBeVisible();
    await field.focus();
    await field.fill('Next question');
    await field.blur();
    await field.focus();
    await field.press('End');
    await field.press('!');
    await expect.poll(() => prewarms).toBe(1);
    expect(ensures).toBe(0);
  });
}
