import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';

const PANE = (id: string) => `.terminal-dashboard > [data-node-id="${id}"]`;
const NEW_PANE = '.terminal-dashboard > [data-node-id]:not([data-node-id="root"]):not([data-node-id="side"])';

async function boot(page: Page, { open = ['root', 'side'], reduceMotion = false } = {}) {
  await installMockApi(page);
  await page.addInitScript(({ open, reduceMotion }) => {
    localStorage.clear(); sessionStorage.clear();
    const ids = ['root', 'side'];
    const titles = ['Migration plan', 'Rollback'];
    const nodes = Object.fromEntries(ids.map((id, i) => [id, {
      nodeId: id, title: titles[i], kind: 'chat', chatId: null, projectId: 'desk', status: 'idle', followUps: [], messagesLoaded: true,
      messages: [{ id: id + '-q', role: 'user', text: titles[i], toolCalls: [], createdAt: 1 },
        { id: id + '-a', role: 'assistant', text: 'A quiet workspace keeps each conversation and its reading position.', toolCalls: [], createdAt: 2 }],
    }]));
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:state', JSON.stringify({ version: 6, activeProjectId: 'desk', nodes, projects: [{
      id: 'desk', name: 'Desk', createdAt: 1, chatIds: ids, activeTreeId: 'tree',
      trees: [{ id: 'tree', rootNodeId: 'root', name: titles[0], createdAt: 1, lastActiveAt: 2 }],
      edges: [{ source: 'root', target: 'side' }],
    }] }));
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarView: 'structure', sidebarCollapsed: true,
      sidebarExpanded: { workspaces: { desk: true }, threads: {}, branches: {} }, paneWidthMode: 'half', reduceMotion }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'desk::tree': open }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'desk::tree': 'root' }));
  }, { open, reduceMotion });
  await page.goto('/');
  await openThreadFromSidebar(page, 'Migration plan');
  await expect(page.locator(PANE('root'))).toBeVisible();
}

async function branchInBackground(page: Page) {
  const composer = page.locator(PANE('root')).getByRole('textbox', { name: 'Message' });
  await composer.click();
  await composer.fill('A tangent');
  await page.locator(PANE('root')).getByRole('button', { name: /^Branch(?! from here)/ }).click();
  await expect(page.locator(NEW_PANE)).toHaveCount(1);
}

const onScreenShare = (page: Page) => page.evaluate((selector) => {
  const strip = document.querySelector('.terminal-dashboard')!.getBoundingClientRect();
  const pane = document.querySelector(selector)!.getBoundingClientRect();
  return Math.max(0, Math.min(pane.right, strip.right) - Math.max(pane.left, strip.left)) / pane.width;
}, NEW_PANE);

test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: 1480, height: 1000 }); });

test('a branch that opens off screen leaves a tab on the right edge that takes you there', async ({ page }, info) => {
  await boot(page);
  const rowHeights = page.evaluate(async () => {
    const row = await new Promise<HTMLElement>(resolve => {
      const observer = new MutationObserver(() => {
        const row = document.querySelector<HTMLElement>('.pane-arrival');
        if (row) { observer.disconnect(); resolve(row); }
      });
      observer.observe(document.querySelector('.pane-arrivals')!, { childList: true, subtree: true });
    });
    const height = row.getBoundingClientRect().height;
    const frames = [];
    for (let i = 0; i < 20; i++) {
      await new Promise(requestAnimationFrame);
      frames.push(row.parentElement!.getBoundingClientRect().height);
    }
    return frames.some(value => value > 0 && value < height);
  });
  await branchInBackground(page);
  expect(await rowHeights).toBe(true);
  expect(await onScreenShare(page)).toBe(0);
  const tab = page.getByRole('group', { name: 'New branches' }).getByRole('button');
  await expect(tab).toHaveCount(1);
  await expect(page.getByRole('group', { name: 'New branches' })).toContainText('New branch');
  // The card sits flush with the strip's right edge; its rows are inset in it.
  await expect.poll(async () => {
    const box = (await page.locator('.pane-arrivals__list').boundingBox())!;
    const strip = (await page.locator('.terminal-dashboard').boundingBox())!;
    return Math.round(box.x + box.width - (strip.x + strip.width));
  }).toBe(0);
  await page.screenshot({ path: info.outputPath('pane-arrival-tab.png') });
  // The reading pane is left where it was.
  await expect(page.locator(PANE('root'))).toBeInViewport();

  const exit = await tab.evaluateHandle(button => {
    const list = button.closest<HTMLElement>('.pane-arrivals__list')!;
    return { list, button };
  });
  const leaving = exit.evaluate(async ({ list, button }) => {
    button.click();
    await new Promise(requestAnimationFrame);
    return list.isConnected && list.inert && list.getAttribute('aria-hidden') === 'true';
  });
  expect(await leaving).toBe(true);
  await expect.poll(() => onScreenShare(page)).toBeGreaterThan(0.99);
  await expect(tab).toHaveCount(0);
});

test('scrolling the branch into view dismisses its tab', async ({ page }) => {
  await boot(page);
  await branchInBackground(page);
  const tab = page.getByRole('group', { name: 'New branches' }).getByRole('button');
  await expect(tab).toHaveCount(1);
  await page.locator('.terminal-dashboard').evaluate(strip => { strip.scrollLeft = strip.scrollWidth; });
  await expect(tab).toHaveCount(0);
  await expect(page.locator(PANE('root'))).not.toBeInViewport({ ratio: 0.6 });
});

test('a branch that opens in view gets no tab', async ({ page }) => {
  await boot(page, { open: ['root'] });
  await branchInBackground(page);
  await expect.poll(() => onScreenShare(page)).toBeGreaterThan(0.99);
  await expect(page.getByRole('group', { name: 'New branches' }).getByRole('button')).toHaveCount(0);
});

test('reduced motion still shows the tab', async ({ page }) => {
  await boot(page, { reduceMotion: true });
  await branchInBackground(page);
  await expect(page.getByRole('group', { name: 'New branches' }).getByRole('button')).toHaveCount(1);
});

test('a pointer pick keeps a visible pane where it is', async ({ page }) => {
  await boot(page);
  await branchInBackground(page);
  const strip = page.locator('.terminal-dashboard');
  const before = await strip.evaluate(el => { el.scrollLeft = el.clientWidth / 8; return el.scrollLeft; });
  await page.locator(PANE('side')).getByText('A quiet workspace keeps each conversation and its reading position.').click();
  await expect(page.locator('[data-pane-caption-id="side"] .pane-caption')).toHaveAttribute('data-focused', 'true');
  expect(await strip.evaluate(el => el.scrollLeft)).toBe(before);
});

test('closing the last pane shows the Home composer in that frame, with no strip left over it', async ({ page }) => {
  await boot(page, { open: ['root'] });
  const observed = await page.evaluate(async () => {
    document.querySelector<HTMLButtonElement>('[data-pane-caption-id="root"] button[aria-label^="Close "]')!.click();
    await new Promise(requestAnimationFrame);
    return { strip: document.querySelector('.terminal-dashboard') !== null, home: document.querySelector('.home-compose') !== null };
  });
  expect(observed).toEqual({ strip: false, home: true });
});

test('a late terminal arrives below the chooser without moving the focused choice', async ({ page }) => {
  await boot(page);
  let release!: () => void;
  const response = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/terminals', async route => {
    await response;
    await route.fulfill({ json: { available: true, terminals: [{ terminalId: 'shared', cwd: '/workspace', lastActiveAt: Date.now(), clients: { desktop: 1, phone: 0 } }] } });
  });
  await page.getByRole('button', { name: 'New pane', exact: true }).click();
  const chooser = page.getByRole('group', { name: 'Choose pane type' });
  const choice = chooser.getByRole('button', { name: 'Review', exact: true });
  await expect(choice).toBeVisible();
  await choice.evaluate(async el => { await Promise.all(el.closest('[data-node-id]')!.getAnimations({ subtree: true }).filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished.catch(() => {}))); });
  const before = await choice.boundingBox();
  release();
  const terminal = chooser.getByRole('button', { name: 'Open terminal — /workspace' });
  await expect(terminal).toBeVisible();
  expect((await choice.boundingBox())?.y).toBe(before?.y);
  expect((await terminal.boundingBox())!.y).toBeGreaterThan((await chooser.getByRole('button', { name: 'Blank branch' }).boundingBox())!.y);
});
