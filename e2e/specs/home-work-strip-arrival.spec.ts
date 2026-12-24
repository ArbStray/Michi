import { expect, test, type Page } from '@playwright/test';
import { companionItem, createCompanionMock } from '../fixtures/companionFixtures';
import { installMockApi } from '../fixtures/mockApi';

// What Home shows under the composer once its read lands: the phone's work strip, or the desktop's
// "N need you" line with its rows (owner 2026-12-23). Either arrives one step after the greeting.
async function arrival(page: Page, target: '.home-work' | '.home-now') {
  const companion = createCompanionMock({ items: [companionItem('cmi-cr', 'CR-123456 needs attention', { summary: '2 unresolved comments', facts: { cr: 'CR-123456', threadsAwaitingYou: 2 } })] });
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
  await page.evaluate((selector) => {
    document.addEventListener('animationstart', event => {
      if (event.animationName === 'home-arrive' && event.target instanceof HTMLElement && event.target.matches(selector)) {
        event.target.dataset.observedDelay = getComputedStyle(event.target).animationDelay;
      }
    });
  }, target);
  release();
  await expect(page.locator(target)).toHaveAttribute('data-observed-delay', '0.06s');
}

test('on the desktop the need-you line joins after the watched Home skeleton, with no strip and no cards', async ({ page }) => {
  await arrival(page, '.home-now');
  await expect(page.getByRole('button', { name: '1 need you, open Today' })).toBeVisible();
  await expect(page.locator('.home-work')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Jump back in' })).toHaveCount(0);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the work strip joins the Recent header after the watched Home skeleton', async ({ page }) => {
    await arrival(page, '.home-work');
    await expect(page.getByRole('region', { name: 'Jump back in' })).toBeVisible();
    await expect(page.locator('.home-now')).toHaveCount(0);
  });
});
