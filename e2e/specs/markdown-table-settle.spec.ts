import { expect, test, type Page } from '@playwright/test';
import { installMockApi, sseBody } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';

// A table in a streaming answer keeps its fixed columns until the turn ends
// (design-ba/g1 markdown-content-table-settle-refit, approved 2026-11-30):
// a pause in the stream re-fits nothing above the reader; the one re-fit, and
// on a phone the cards, come with the end of the turn.

declare global {
  interface Window { tableStream?: ReadableStreamDefaultController<Uint8Array> }
}

const HEAD = '| Primitive | Old layer | New layer |\n| --- | --- | --- |\n';
const ROWS = [
  '| LabelSwap | 80 ms, opacity linear | at once, 180 ms, rises 4 px |\n',
  '| LineSwap | 120 ms on EASE.out | after 40 ms, 180 ms, rises 3 px |\n',
  '| LineGlyphSwap | 100 ms on EASE.out, scale .6 | 180 ms on EASE.out, scale .6 → 1 |\n',
  '| GlyphSlot | 100 ms, its room closes over 220 ms | 220 ms, its room opens with the row’s gap |\n',
];
const AFTER = '\nThe dip comes from the eased exit: at 40 ms the old word is at a quarter of its ink and the new one has not started.\n';

interface Frame { t: number; settled: boolean; cards: boolean; firstColumn: number | null; height: number | null; rows: number; finalText: boolean }

async function boot(page: Page) {
  await installMockApi(page);
  await page.addInitScript(() => {
    localStorage.clear();
    sessionStorage.clear();
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url, location.href);
      if (/\/chats\/[^/]+\/message$/.test(url.pathname) && init?.method === 'POST') {
        return new Response(new ReadableStream<Uint8Array>({ start(controller) { window.tableStream = controller; } }),
          { headers: { 'content-type': 'text/event-stream' } });
      }
      return originalFetch(input, init);
    };
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:ff:streamingMarkdownBlocks', 'true');
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: true }));
    localStorage.setItem('michi:v1:state', JSON.stringify({
      version: 6, activeProjectId: 'tables', projects: [{
        id: 'tables', name: 'Table settle', chatIds: ['root'], edges: [], contexts: [], createdAt: 1,
        trees: [{ id: 'tree', rootNodeId: 'root', name: 'Tables', createdAt: 1, lastActiveAt: 1 }], activeTreeId: 'tree',
      }],
      nodes: { root: {
        nodeId: 'root', chatId: 'mock-root', runtimeId: 'claude', kind: 'chat', projectId: 'tables', title: 'Tables',
        messagesLoaded: true, followUps: [], status: 'idle',
        messages: [
          { id: 'q0', role: 'user', text: 'Earlier question', toolCalls: [], createdAt: 1 },
          { id: 'a0', role: 'assistant', text: 'Earlier answer', toolCalls: [], createdAt: 2 },
        ],
      } },
    }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'tables::tree': ['root'] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'tables::tree': 'root' }));
  });
  await page.goto('/');
  await openThreadFromSidebar(page, 'Tables');
  await expect(page.getByText('Earlier answer', { exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

async function send(page: Page, body: string) {
  await page.evaluate((text) => window.tableStream!.enqueue(new TextEncoder().encode(text)), body);
}
const chunk = (text: string) => sseBody([{ event: 'chunk', data: { text } }]);

/** Records the answer's table every frame until `read` is called. */
async function record(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__frames = [];
    w.__stop = false;
    const t0 = performance.now();
    const tick = () => {
      const table = document.querySelector<HTMLTableElement>('[data-role="assistant"]:last-of-type .michi-table-feature table');
      const cell = table?.querySelector('tbody td');
      w.__frames.push({
        t: performance.now() - t0,
        settled: !!table?.classList.contains('michi-table-settled'),
        cards: !!table?.hasAttribute('data-cards'),
        firstColumn: cell ? cell.getBoundingClientRect().width : null,
        height: table ? table.closest('.michi-table-scroll')!.getBoundingClientRect().height : null,
        finalText: !!table?.textContent?.includes('final cell marker')
          && !!table.closest('[data-role="assistant"]')?.textContent?.includes('new one has not started.'),
        rows: table?.tBodies[0]?.rows.length ?? 0,
      });
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return async (): Promise<Frame[]> => page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__stop = true;
    return w.__frames;
  });
}

for (const width of [1280, 390]) {
  test.describe(`a streamed table at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: width === 390, isMobile: width === 390 });

    test('keeps its columns through pauses in the stream and re-fits once, when the turn ends', async ({ page }) => {
      await boot(page);
      await page.locator('[contenteditable="true"]').first().fill('Compare the swaps');
      await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
      await expect.poll(() => page.evaluate(() => !!window.tableStream)).toBe(true);
      const read = await record(page);
      await send(page, chunk(`Here is how the swaps compare:\n\n${HEAD}${ROWS[0]}${ROWS[1]}`));
      const table = page.locator('[data-role="assistant"]').last().locator('.michi-table-feature table');
      await expect(table.locator('tbody tr')).toHaveCount(2);
      // A pause well past the old 400 ms settle: nothing may re-fit.
      await page.waitForTimeout(900);
      await send(page, chunk(ROWS[2]));
      await expect(table.locator('tbody tr')).toHaveCount(3);
      await page.waitForTimeout(900);
      const streamed = await read();
      const withTable = streamed.filter((f) => f.rows >= 2);
      expect(withTable.length, 'frames with the table on screen').toBeGreaterThan(30);
      expect(withTable.some((f) => f.settled || f.cards), 'no frame re-fits the table while the turn is live').toBe(false);
      const columns = new Set(withTable.map((f) => Math.round(f.firstColumn!)));
      expect(columns.size, 'the first column keeps one width while the turn is live').toBe(1);

      // The turn ends: one re-fit, and on a phone the cards.
      const readEnd = await record(page);
      await page.evaluate((body) => { window.tableStream!.enqueue(new TextEncoder().encode(body)); window.tableStream!.close(); },
        sseBody([{ event: 'chunk', data: { text: ROWS[3] + '| Last | ' + 'wide final cell '.repeat(40) + '| final cell marker |\n' + AFTER } },
          { event: 'done', data: { stopReason: 'end_turn', persisted: true } }]));
      await expect(table).toHaveClass(/michi-table-settled/);
      // Cards are marked wherever a header row allows them; only the phone's CSS draws them (index.css).
      await expect(table).toHaveAttribute('data-cards', '');
      await expect.poll(() => table.evaluate((el) => getComputedStyle(el.querySelector('tbody tr')!).display)).toBe(width === 390 ? 'block' : 'table-row');
      await page.waitForTimeout(400);
      const ended = await readEnd();
      const settledFrom = ended.findIndex((f) => f.settled);
      expect(settledFrom).toBeGreaterThanOrEqual(0);
      expect(ended[settledFrom].finalText, 'the last cell and trailing prose are fully visible on the first settled frame').toBe(true);
      // Settled is for good: the final parse swaps in settled too (MO-18).
      expect(ended.slice(settledFrom).every((f) => f.settled)).toBe(true);
      // The re-fit is one step: the final parse swaps in without motion (MO-18), and the
      // wrapper's height holds from the first settled frame on.
      const heights = ended.slice(settledFrom).map((f) => Math.round(f.height!));
      expect(new Set(heights).size, 'one height once settled').toBe(1);
    });
  });
}
