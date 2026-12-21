import { expect, test } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';
const COMPOSER = '.terminal-dashboard .terminal-composer';

// The phone keyboard stays up while a model is picked (ST-38). No keyboard
// is simulated: the visual viewport never shrinks, so the field is kept by
// its focus under a finger alone.
test('a finger on the model chip and its rows leaves the field focused', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 440, height: 900 }, hasTouch: true, isMobile: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
  });
  const page = await context.newPage();
  await installMockApi(page, { custom: async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/agent/models') || path.endsWith('/agent/runtime-catalog')) {
      await route.fulfill({ json: { models: [{ id: 'alpha', label: 'Alpha' }, { id: 'beta', label: 'Beta' }], providers: [],
        capabilities: { models: true, reasoning: true, supportedReasoningLevels: ['low', 'high'] } } }); return true;
    }
    if (!path.endsWith('/agent/status')) return false;
    await route.fulfill({ json: { runtime: 'kiro', label: 'Kiro', hasRequiredKey: true, capabilities: { modes: true, permissions: true, models: true, spawnBranches: true, reasoning: true, supportedReasoningLevels: ['low', 'high'] },
      availableRuntimes: [{ id: 'kiro', label: 'Kiro', available: true }] } });
    return true;
  } });
  await page.addInitScript(() => {
    localStorage.clear(); sessionStorage.clear();
    const nodes = { root: { nodeId: 'root', title: 'Root note', kind: 'chat', chatId: null, projectId: 'phone', status: 'idle', followUps: [], messagesLoaded: true,
      messages: [{ id: 'q', role: 'user', text: 'Root note', toolCalls: [], createdAt: 1 }, { id: 'a', role: 'assistant', text: 'Hello', toolCalls: [], createdAt: 2 }] } };
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:state', JSON.stringify({ version: 6, activeProjectId: 'phone', nodes, projects: [{ id: 'phone', name: 'Mobile workspace', createdAt: 1, chatIds: ['root'], activeTreeId: 'tree',
      trees: [{ id: 'tree', rootNodeId: 'root', name: 'Root note', createdAt: 1, lastActiveAt: 2 }], edges: [] }] }));
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: true }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'phone::tree': ['root'] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'phone::tree': 'root' }));
  });
  await page.goto('/');
  await openThreadFromSidebar(page, 'Root note');
  const field = page.locator(`${COMPOSER} [contenteditable="true"]`);
  await field.tap();
  const focused = () => field.evaluate((el) => el === document.activeElement);
  expect(await focused()).toBe(true);
  await page.locator(`${COMPOSER} .composer-model-trigger`).tap();
  await expect(page.getByRole('dialog', { name: 'Model settings' })).toBeVisible();
  expect(await focused()).toBe(true);
  const picker = page.getByRole('dialog', { name: 'Model settings' });
  await expect(picker).toHaveClass(/ui-sheet/);
  await expect(picker.getByRole('searchbox')).toHaveCount(0);
  await picker.getByRole('menuitemradio', { name: 'Beta', exact: true }).tap();
  await expect(picker).toBeVisible();
  expect(await focused()).toBe(true);
  await picker.getByRole('button', { name: 'Effort for Beta' }).tap();
  expect(await focused()).toBe(true);
  await picker.getByRole('menuitemradio', { name: 'High', exact: true }).tap();
  await expect(picker).toBeHidden();
  expect(await focused()).toBe(true);
  await context.close();
});
