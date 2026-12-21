import { expect, test } from '@playwright/test';
import { installMockApi, sseBody } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';

declare global {
  interface Window { cjkEmphasisStream?: ReadableStreamDefaultController<Uint8Array> }
}

const paragraph = '**示例文字可以加粗。**12/10 有人更新了示例文档。';
const savedAnswer = `${paragraph}\n\n- **示例分组 Alpha，不能套用 Beta 的结论。**10/27 已有示例报告。`;

for (const width of [1440, 390]) {
  test.describe(`CJK emphasis at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: width === 390, isMobile: width === 390 });

    test('renders user messages and streamed and settled replies with the same emphasis', async ({ page }, info) => {
      await installMockApi(page);
      await page.addInitScript((text) => {
        localStorage.setItem('michi:migrated', '1');
        localStorage.setItem('michi:v1:prefs', JSON.stringify({
          terminalPalette: 'monokai', reduceMotion: true, onboardingCompletedAt: 1,
        }));
        localStorage.setItem('michi:ff:streamingMarkdownBlocks', 'true');
        localStorage.setItem('michi:v1:state', JSON.stringify({
          version: 6, activeProjectId: 'emphasis', projects: [{
            id: 'emphasis', name: 'Markdown', chatIds: ['root'], edges: [], contexts: [], createdAt: 1,
            trees: [{ id: 'tree', rootNodeId: 'root', name: 'Emphasis', createdAt: 1, lastActiveAt: 1 }], activeTreeId: 'tree',
          }],
          nodes: { root: {
            nodeId: 'root', chatId: 'mock-root', runtimeId: 'claude', kind: 'chat', projectId: 'emphasis',
            title: 'Emphasis', messagesLoaded: true, followUps: [], status: 'idle',
            messages: [
              { id: 'q0', role: 'user', text: 'Saved question', toolCalls: [], createdAt: 1 },
              { id: 'a0', role: 'assistant', text, toolCalls: [], createdAt: 2 },
            ],
          } },
        }));
        sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'emphasis::tree': ['root'] }));
        sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'emphasis::tree': 'root' }));
        const originalFetch = window.fetch.bind(window);
        window.fetch = async (input, init) => {
          const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url, location.href);
          if (/\/chats\/[^/]+\/message$/.test(url.pathname) && init?.method === 'POST') {
            return new Response(new ReadableStream<Uint8Array>({
              start(controller) { window.cjkEmphasisStream = controller; },
            }), { headers: { 'content-type': 'text/event-stream' } });
          }
          return originalFetch(input, init);
        };
      }, savedAnswer);
      await page.goto('/');
      await openThreadFromSidebar(page, 'Emphasis');
      await expect(page.locator('.terminal-message-assistant li strong')).toHaveText('示例分组 Alpha，不能套用 Beta 的结论。');
      await page.locator('[contenteditable="true"]').first().fill('- **用户消息。**后文。');
      await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
      await expect(page.locator('.terminal-message-user strong')).toHaveText('用户消息。');
      await expect.poll(() => page.evaluate(() => !!window.cjkEmphasisStream)).toBe(true);

      await page.evaluate((body) => window.cjkEmphasisStream!.enqueue(new TextEncoder().encode(body)),
        sseBody([{ event: 'chunk', data: { text: `${paragraph}\n\n- **示例分组 Alpha，不能套用 Beta 的结论。` } }]));
      const message = page.locator('.terminal-message-assistant').last();
      await expect(message.locator('p strong').first()).toHaveText('示例文字可以加粗。');
      await page.evaluate((body) => window.cjkEmphasisStream!.enqueue(new TextEncoder().encode(body)),
        sseBody([{ event: 'chunk', data: { text: '**10/27 已有示例报告。' } }]));
      await expect(message.locator('li strong')).toHaveText('示例分组 Alpha，不能套用 Beta 的结论。');
      await expect.poll(async () => (await message.locator('.prose').allTextContents()).join('')).not.toContain('**');

      await page.evaluate((body) => {
        window.cjkEmphasisStream!.enqueue(new TextEncoder().encode(body));
        window.cjkEmphasisStream!.close();
      }, sseBody([{ event: 'done', data: { stopReason: 'end_turn', persisted: true } }]));
      await expect(page.getByRole('button', { name: 'Send (Enter)', exact: true })).toBeVisible();
      await expect(message.locator('[data-markdown-reinterpret-hz]')).toHaveCount(0);
      await expect(message.locator('p strong')).toHaveText('示例文字可以加粗。');
      await expect(message.locator('li strong')).toHaveText('示例分组 Alpha，不能套用 Beta 的结论。');
      await expect.poll(async () => (await message.locator('.prose').allTextContents()).join('')).not.toContain('**');
      await page.evaluate(() => document.fonts.ready);
      await expect.poll(async () => Number(await message.locator('li strong').evaluate((el) => getComputedStyle(el).fontWeight))).toBeGreaterThan(400);
      await message.screenshot({ path: info.outputPath('cjk-emphasis.png') });

      // Reopen the saved text through hydration, independent of the live stream.
      await page.reload();
      await openThreadFromSidebar(page, 'Emphasis');
      await expect(page.locator('.terminal-message-assistant').last().locator('li strong')).toHaveText('示例分组 Alpha，不能套用 Beta 的结论。');
    });
  });
}
