import { expect, test, type Page } from '@playwright/test';
import { longConversationMessages } from '../fixtures/longConversationPerf';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';

/**
 * A click inside a pane focuses it (TPane calls focusPane and setFocusedNodeId)
 * and must not re-render the transcript it lands in: at 600 messages one such
 * render measured ~130ms of script at 4x CPU throttle. setProjects handed out a
 * fresh array for an update that changed nothing, which rebuilt activateTree →
 * revealNode → openNodePane → the three callbacks PaneMessageList's memo compares.
 */
const MESSAGES = 60;

function state() {
  const messages = longConversationMessages(0, MESSAGES);
  return { version: 6, activeProjectId: 'w',
    projects: [{ id: 'w', name: 'W', createdAt: 1, chatIds: ['n0'], activeTreeId: 't',
      trees: [{ id: 't', rootNodeId: 'n0', name: 'Thread', createdAt: 1, lastActiveAt: 2 }], edges: [] }],
    nodes: { n0: { nodeId: 'n0', kind: 'chat', chatId: null, projectId: 'w', status: 'idle', followUps: [],
      messagesLoaded: true, title: 'Thread', messages } } };
}

async function boot(page: Page) {
  await installMockApi(page);
  await page.addInitScript((s) => {
    localStorage.clear(); sessionStorage.clear();
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, reduceMotion: true }));
    localStorage.setItem('michi:v1:state', JSON.stringify(s));
    (window as unknown as { __MICHI_RENDER_COUNTERS__: unknown }).__MICHI_RENDER_COUNTERS__ =
      { enabled: true, counts: {}, componentCounts: {} };
  }, state());
  await page.goto('/');
  await openThreadFromSidebar(page, 'Thread');
  await expect(page.locator('[data-node-id="n0"] [data-msg-id="a-n0-59"]')).toHaveCount(1, { timeout: 20_000 });
  await page.evaluate(async () => { await document.fonts.ready; });
  await page.waitForTimeout(1500);
}

async function clickableParagraph(page: Page) {
  return page.evaluate(() => {
    const paragraphs = Array.from(document.querySelectorAll<HTMLElement>('[data-node-id="n0"] .prose p'));
    for (let i = paragraphs.length - 1; i >= 0; i--) {
      const box = paragraphs[i].getBoundingClientRect();
      if (box.top > 80 && box.bottom < window.innerHeight - 200 && box.width > 200) {
        return { x: box.left + 40, y: box.top + box.height / 2 };
      }
    }
    throw new Error('no visible paragraph');
  });
}

const renders = (page: Page) => page.evaluate(() =>
  (window as unknown as { __MICHI_RENDER_COUNTERS__: { counts: Record<string, number> } })
    .__MICHI_RENDER_COUNTERS__.counts['PaneMessageList:n0'] ?? 0);

test('a click or double click in a pane does not re-render its message list', async ({ page }) => {
  await boot(page);
  await page.mouse.click(1, 1); // let any first-click focus land before measuring
  await page.waitForTimeout(400);

  const start = await renders(page);
  const at = await clickableParagraph(page);
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(500);
  expect(await renders(page)).toBe(start);

  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await page.waitForTimeout(300);
  const beforeDouble = await renders(page);
  await page.mouse.dblclick(at.x, at.y);
  await page.waitForTimeout(500);
  expect(await renders(page)).toBe(beforeDouble);
});
