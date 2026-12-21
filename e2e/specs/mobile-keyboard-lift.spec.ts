import { expect, test, type Browser, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';

// Model viewport geometry; native iOS focus-time page panning still needs an
// iPhone check. Chromium and Playwright WebKit do not reproduce it exactly.
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const WIDTH = 440;
const HEIGHT = 900;
// The keyboard with its ^ ∨ ✓ bar: Safari leaves both out of the visual viewport.
const KEYBOARD = 336;
const COMPOSER = '.terminal-dashboard .terminal-composer';
const TRANSCRIPT = '.terminal-dashboard .terminal-pane__transcript';

async function bootIPhone(browser: Browser, baseURL: string | undefined, reduceMotion: boolean) {
  const context = await browser.newContext({ baseURL, viewport: { width: WIDTH, height: HEIGHT }, hasTouch: true, isMobile: true, userAgent: IPHONE_UA });
  const page = await context.newPage();
  await installMockApi(page, {});
  await page.addInitScript(({ width, keyboard, reduceMotion }) => {
    const viewport = Object.assign(new EventTarget(), { offsetTop: 0, offsetLeft: 0, pageTop: 0, pageLeft: 0, width: innerWidth, height: innerHeight, scale: 1 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => viewport });
    (window as unknown as { keyboard: (h: number) => void }).keyboard = (h) => {
      viewport.height = innerHeight - h;
      viewport.dispatchEvent(new Event('resize'));
    };
    localStorage.clear(); sessionStorage.clear();
    // The keyboard came up here before, so a tap can lift for it at once.
    localStorage.setItem('michi:keyboardHeight', JSON.stringify({ width, height: keyboard }));
    const answer = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1}: a quiet workspace keeps each conversation where it was left.`).join('\n\n');
    const nodes = { root: {
      nodeId: 'root', title: 'Root note', kind: 'chat', chatId: null, projectId: 'phone', status: 'idle', followUps: [], messagesLoaded: true,
      messages: [{ id: 'q', role: 'user', text: 'Root note', toolCalls: [], createdAt: 1 },
        { id: 'a', role: 'assistant', text: answer, toolCalls: [], createdAt: 2 }],
    } };
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:state', JSON.stringify({ version: 6, activeProjectId: 'phone', nodes, projects: [{
      id: 'phone', name: 'Mobile workspace', createdAt: 1, chatIds: ['root'], activeTreeId: 'tree',
      trees: [{ id: 'tree', rootNodeId: 'root', name: 'Root note', createdAt: 1, lastActiveAt: 2 }], edges: [],
    }] }));
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: true, reduceMotion }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'phone::tree': ['root'] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'phone::tree': 'root' }));
  }, { width: WIDTH, keyboard: KEYBOARD, reduceMotion });
  await page.goto('/');
  await openThreadFromSidebar(page, 'Root note');
  await expect(page.locator(COMPOSER)).toHaveAttribute('data-collapsed', 'true');
  await page.evaluate(() => document.fonts.ready);
  return { context, page };
}

const keyboard = (page: Page, height: number) => page.evaluate((h) => (window as unknown as { keyboard: (h: number) => void }).keyboard(h), height);
const field = (page: Page) => page.locator(`${COMPOSER} [contenteditable="true"]`);
const composerBottom = async (page: Page) => { const box = (await page.locator(COMPOSER).boundingBox())!; return Math.round(box.y + box.height); };
const scrollTop = (page: Page) => page.locator(TRANSCRIPT).evaluate((el) => el.scrollTop);
/** Scroll as the reader would: the wheel ends the pane's open-time restore, which holds its place. */
const scrollTo = (page: Page, where: 'middle' | 'end') => page.locator(TRANSCRIPT).evaluate((el, where) => {
  el.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 }));
  el.scrollTop = where === 'end' ? el.scrollHeight : (el.scrollHeight - el.clientHeight) / 2;
}, where);

for (const reduceMotion of [false, true]) {
  test(`a transcript read above its end stays put while the composer rides the keyboard (reduce motion: ${reduceMotion})`, async ({ browser, baseURL }) => {
    const { context, page } = await bootIPhone(browser, baseURL, reduceMotion);
    try {
      const rest = await composerBottom(page);
      const topbar = await page.locator('.terminal-topbar').boundingBox();
      const body = await page.locator(TRANSCRIPT).boundingBox();
      await scrollTo(page, 'middle');
      const index = await page.locator(TRANSCRIPT).evaluate((el) => {
        const middle = el.getBoundingClientRect().top + el.clientHeight / 2;
        return [...el.querySelectorAll('p')].findIndex((p) => { const r = p.getBoundingClientRect(); return r.top <= middle && r.bottom >= middle; });
      });
      expect(index).toBeGreaterThan(0);
      const probe = page.locator(`${TRANSCRIPT} p`).nth(index);
      const top = (await probe.boundingBox())!.y;
      const scrolled = await scrollTop(page);

      await field(page).tap();
      await expect(field(page)).toBeFocused();
      // The tap lifts for the keyboard it remembers, before the viewport reports one
      // (which gives up on it after 1.2s).
      await expect.poll(() => composerBottom(page), { timeout: 1000 }).toBe(HEIGHT - KEYBOARD - 12);
      expect(await field(page).evaluate((el) => el.style.transform)).toBe('');
      await keyboard(page, KEYBOARD);
      await expect.poll(() => composerBottom(page)).toBe(HEIGHT - KEYBOARD - 12);
      expect(await page.locator('.terminal-topbar').boundingBox()).toEqual(topbar);
      expect(await page.locator(TRANSCRIPT).boundingBox()).toEqual(body);
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      expect((await probe.boundingBox())!.y).toBe(top);
      expect(await scrollTop(page)).toBe(scrolled);

      await keyboard(page, 0);
      await expect(page.locator(COMPOSER)).toHaveAttribute('data-collapsed', 'true');
      await expect.poll(() => composerBottom(page)).toBe(rest);
      expect((await probe.boundingBox())!.y).toBe(top);
    } finally {
      await context.close();
    }
  });

  test(`a transcript read at its end keeps its last lines above the lifted composer (reduce motion: ${reduceMotion})`, async ({ browser, baseURL }) => {
    const { context, page } = await bootIPhone(browser, baseURL, reduceMotion);
    try {
      await scrollTo(page, 'end');
      await field(page).tap();
      await keyboard(page, KEYBOARD);
      await expect.poll(() => composerBottom(page)).toBe(HEIGHT - KEYBOARD - 12);
      const composerTop = (await page.locator(COMPOSER).boundingBox())!.y;
      const last = (await page.locator(`${TRANSCRIPT} p`).last().boundingBox())!;
      expect(last.y + last.height).toBeLessThanOrEqual(composerTop);
      expect(await page.locator(TRANSCRIPT).evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
    } finally {
      await context.close();
    }
  });
}
