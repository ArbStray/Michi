import { expect, test } from '@playwright/test';
import { createCompanionMock } from '../fixtures/companionFixtures';
import { installMockApi } from '../fixtures/mockApi';

test('the work strip joins the Recent header after the watched Home skeleton', async ({ page }) => {
  const companion = createCompanionMock();
  const workspace = {
    workspace: { id: 'ws', name: 'Launch', created_at: 1, active_tree_id: 'tree' },
    trees: [{ id: 'tree', workspace_id: 'ws', root_node_id: 'chat', created_at: 1 }],
    nodes: [{ id: 'chat', workspace_id: 'ws', tree_id: 'tree', kind: 'chat', title: 'Launch plan', status: 'idle', created_at: 1 }],
    messages: [], edges: [], contexts: [], artifacts: [],
  };
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  await installMockApi(page, { workspaces: [workspace], custom: async route => {
    if (new URL(route.request().url()).pathname === '/api/home/cards') {
      await ready;
      await route.fulfill({ json: { sets: [], greeting: null, generatedAt: 1, inputFingerprint: 'home' } });
      return true;
    }
    return companion.handle(route);
  } });
  await page.addInitScript(() => {
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1 }));
  });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const gotCompanion = page.waitForResponse(response => new URL(response.url()).pathname === '/api/companion');
  await page.goto('/');
  await expect(page.locator('.home-card-skeleton')).toHaveCount(3);
  await gotCompanion;
  await page.evaluate(() => {
    document.addEventListener('animationstart', event => {
      if (event.animationName === 'home-arrive' && event.target instanceof HTMLElement && event.target.matches('.home-work')) {
        event.target.dataset.observedDelay = getComputedStyle(event.target).animationDelay;
      }
    });
  });
  release();
  await expect(page.locator('.home-work')).toHaveAttribute('data-observed-delay', '0.06s');
});
