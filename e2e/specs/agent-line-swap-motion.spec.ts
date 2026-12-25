import { expect, test, type Page } from '@playwright/test';
import { bootWithWorkspace, installMockApi, sseBody, type SseEvent } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';

/**
 * The line chrome's swaps stay lit (agent-lineswap-dim, approved 2026-11-30):
 * when the lead changes, the old words' opacity leaves linearly while the new
 * words start at once (LineSwap); the status glyph's exit is linear too
 * (LineGlyphSwap). The rest dips, back once the lead has settled, only when
 * the lead changed with it; when the rest alone changes it cross-fades in
 * place. Under reduced motion the same fades run with no travel.
 *
 * The turn streams through a ReadableStream the test holds, so each event
 * lands when the test says (the mock's route sends its whole body at once).
 */

interface Frame { t: number; lead: number; rest: number; glyph: number; moving: boolean; fading: boolean; doubled: boolean }

async function boot(page: Page, reduce?: 'os' | 'pref') {
  await installMockApi(page);
  if (reduce === 'os') await page.emulateMedia({ reducedMotion: 'reduce' });
  if (reduce === 'pref') await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, reduceMotion: true })));
  await page.addInitScript(() => {
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url, location.href);
      if (/\/chats\/[^/]+\/message$/.test(url.pathname)) {
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            (window as unknown as { __turn: ReadableStreamDefaultController<Uint8Array> }).__turn = controller;
            init?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true });
          },
        }), { headers: { 'content-type': 'text/event-stream' } });
      }
      return originalFetch(input, init);
    };
  });
  await bootWithWorkspace(page, 'Line swap motion');
  await page.locator(COMPOSER_EDITOR).first().fill('Look at the swap primitives');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await page.waitForFunction(() => !!(window as unknown as { __turn?: unknown }).__turn);
  const send = (events: SseEvent[]) => page.evaluate((body) => {
    (window as unknown as { __turn: ReadableStreamDefaultController<Uint8Array> }).__turn.enqueue(new TextEncoder().encode(body));
  }, sseBody(events));
  const line = page.locator('.agent-line[data-live]').first();
  return { send, line };
}

const settled = (page: Page) => expect.poll(() => page.locator('.agent-line[data-live]').first().evaluate((row) => ({
  animations: row.getAnimations({ subtree: true }).filter((a) => a.playState === 'running' && !(a instanceof CSSAnimation)).length,
  leaving: row.querySelectorAll('[data-leaving]').length,
}))).toEqual({ animations: 0, leaving: 0 });

/** Records the live line every frame until `read` is called: each slot's brightest layer, and whether any layer is mid-travel. */
async function record(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__frames = [];
    w.__stop = false;
    const t0 = performance.now();
    // What is drawn: a layer taken out as it leaves (reduced motion) is not.
    const drawn = (els: Element[]) => els.filter((el) => getComputedStyle(el).display !== 'none').map((el) => Number(getComputedStyle(el).opacity));
    const brightest = (els: Element[]) => Math.max(0, ...drawn(els));
    const tick = () => {
      const row = document.querySelector<HTMLElement>('.agent-line[data-live]');
      if (row) {
        const layers = [...row.querySelectorAll('.agent-line__layer, .agent-line__glyph')];
        w.__frames.push({
          t: performance.now() - t0,
          lead: brightest([...row.querySelectorAll('.agent-line__lead .agent-line__layer')]),
          rest: brightest([...row.querySelectorAll('.agent-line__rest .agent-line__layer')]),
          glyph: brightest([...row.querySelectorAll('.agent-line__ico .agent-line__glyph')]),
          moving: layers.some((el) => { const t = getComputedStyle(el).transform; return t !== 'none' && t !== 'matrix(1, 0, 0, 1, 0, 0)'; }),
          fading: drawn(layers).some((opacity) => opacity > 0 && opacity < 1),
          doubled: ['.agent-line__lead .agent-line__layer', '.agent-line__ico .agent-line__glyph']
            .some((slot) => drawn([...row.querySelectorAll(slot)]).filter((opacity) => opacity > 0).length > 1),
        });
      }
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

const floor = (frames: Frame[], slot: 'lead' | 'rest' | 'glyph') => Math.min(...frames.map((f) => f[slot]));

const read = (id: string, file: string, status: 'running' | 'completed'): SseEvent => ({
  event: status === 'running' ? 'tool_call' : 'tool_call_update',
  data: { toolCallId: id, title: 'Read', kind: 'read', status, inputJson: JSON.stringify({ file_path: `frontend/src/${file}` }) },
});

test('the running spinner rotates without laying out the page each frame', async ({ page }) => {
  const { send, line } = await boot(page);
  await send([{ event: 'thought', data: { text: 'Checking the running indicator.\n' } }]);
  const spinner = line.locator('[data-spinner]');
  await expect(spinner).toHaveCount(1);
  await settled(page);
  await page.evaluate(() => document.fonts.ready);
  const client = await page.context().newCDPSession(page);
  try {
    await client.send('Performance.enable');
    const before = await client.send('Performance.getMetrics');
    const turning = spinner.locator('..');
    const first = await turning.evaluate(el => getComputedStyle(el).transform);
    // Not a whole turn, which would end on the angle it began at.
    await page.waitForTimeout(1300);
    const last = await turning.evaluate(el => getComputedStyle(el).transform);
    const after = await client.send('Performance.getMetrics');
    const layouts = (metrics: typeof before.metrics) => metrics.find(metric => metric.name === 'LayoutCount')!.value;
    expect(layouts(after.metrics) - layouts(before.metrics), 'an idle spinner must not relayout the document each frame').toBeLessThan(8);
    expect(last, 'the visible spinner still rotates').not.toBe(first);
    expect(await spinner.evaluate(el => getComputedStyle(el).animationName)).toBe('none');
  } finally {
    await client.detach();
  }
  await send([{ event: 'done', data: { stopReason: 'end_turn' } }]);
});

test('the lead, rest and glyph swap without the line going dark, and the rest dips only with a new lead', async ({ page }) => {
  const { send, line } = await boot(page);
  const lead = line.locator('.agent-line__lead .agent-line__layer:not([data-leaving])');
  const rest = line.locator('.agent-line__rest .agent-line__layer:not([data-leaving])');

  // The glyph swaps: the run's spinner replaces its first glyph at 200 ms.
  let stop = await record(page);
  // A newline finishes the sentence (thoughtPreview counts Latin punctuation only before whitespace).
  await send([{ event: 'thought', data: { text: 'Reading the swap primitives first.\n' } }]);
  await expect(lead).toHaveText('Thinking…');
  await expect(rest).toHaveText('Reading the swap primitives first.');
  await expect(line.locator('[data-spinner]')).toHaveCount(1);
  await settled(page);
  let frames = await stop();
  expect(frames.some((f) => f.glyph < 1), 'the glyph swapped inside the recording').toBe(true);
  // Chromium 2026-11-30: about 0.69 at the dimmest frame; the old eased exit went to 0.40.
  expect(floor(frames, 'glyph'), 'the glyph never fades out before its successor shows').toBeGreaterThanOrEqual(0.5);
  // Past the thought preview's dwell (600 ms) and the label's (400 ms), so the next change swaps at once.
  await page.waitForTimeout(700);

  // Only the rest changes: it cross-fades in place, no dip.
  stop = await record(page);
  await send([{ event: 'thought', data: { text: 'Then the tests.\n' } }]);
  await expect(rest).toHaveText('Then the tests.');
  await expect(rest).not.toHaveAttribute('data-dip', '');
  await settled(page);
  frames = await stop();
  expect(frames.length, 'frames recorded').toBeGreaterThanOrEqual(5);
  expect(floor(frames, 'lead'), 'the lead stays put').toBeGreaterThanOrEqual(0.98);
  // Chromium 2026-11-30: about 0.65–0.73 at the dimmest frame; the old timing (back only after 150 ms) went to 0.
  expect(floor(frames, 'rest'), 'the rest never fades out before its successor shows').toBeGreaterThanOrEqual(0.5);

  await page.waitForTimeout(400);
  // The lead changes: the old words leave under the new ones.
  stop = await record(page);
  await send([read('r1', 'agentBlockMotion.tsx', 'running')]);
  await expect(lead).toHaveText('Read agentBlockMotion.tsx…');
  await settled(page);
  frames = await stop();
  // Chromium 2026-11-30: about 0.74 at the dimmest frame; with the old timings (an eased exit under a lead that
  // waited 40 ms) it fell to 0.15.
  expect(floor(frames, 'lead'), 'the lead never fades out before its successor shows').toBeGreaterThanOrEqual(0.5);
  expect(frames.some((f) => f.moving), 'the lead rises').toBe(true);

  await page.waitForTimeout(400);
  // The next step: the lead changes and the record appears beside it, so the record dips (back once the lead has settled).
  stop = await record(page);
  await send([read('r1', 'agentBlockMotion.tsx', 'completed'), read('r2', 'tokens.ts', 'running')]);
  await expect(lead).toHaveText('Read tokens.ts…');
  await expect(rest).toHaveAttribute('data-dip', '');
  await settled(page);
  frames = await stop();
  expect(floor(frames, 'lead')).toBeGreaterThanOrEqual(0.5);

  await send([{ event: 'done', data: { stopReason: 'end_turn' } }]);
  await expect(page.locator('.agent-line[data-live]')).toHaveCount(0);
});

// A layer decides its reduced form when it mounts, so the setting is on before the line is.
for (const [trigger, reduce] of [['the OS setting', 'os'], ['Settings › Reduce motion', 'pref']] as const) {
  test(`under reduced motion from ${trigger}, each swap is one frame: never dark, never doubled, and nothing fades or travels`, async ({ page }) => {
    const { send, line } = await boot(page, reduce);
    const lead = line.locator('.agent-line__lead .agent-line__layer:not([data-leaving])');
    await send([{ event: 'thought', data: { text: 'Reading the swap primitives first.\n' } }]);
    await expect(lead).toHaveText('Thinking…');
    await page.waitForTimeout(700);
    await settled(page);
    const stop = await record(page);
    await send([read('r1', 'agentBlockMotion.tsx', 'running')]);
    await expect(lead).toHaveText('Read agentBlockMotion.tsx…');
    await expect(line.locator('[data-spinner]')).toHaveCount(1);
    await expect.poll(() => line.locator('[data-spinner]').evaluate(el =>
      el.getAnimations({ subtree: true }).some(animation => animation.playState === 'running'),
    )).toBe(false);
    await settled(page);
    const frames = await stop();
    expect(frames.length, 'frames recorded').toBeGreaterThanOrEqual(3);
    expect(floor(frames, 'lead'), 'the lead is at full ink every frame').toBe(1);
    expect(floor(frames, 'glyph'), 'the glyph is at full ink every frame').toBe(1);
    expect(frames.some((f) => f.fading), 'nothing fades').toBe(false);
    expect(frames.some((f) => f.doubled), 'the old words and glyph are gone in the frame the new ones show').toBe(false);
    expect(frames.some((f) => f.moving), 'nothing travels').toBe(false);
    await send([{ event: 'done', data: { stopReason: 'end_turn' } }]);
    await expect(page.locator('.agent-line[data-live]')).toHaveCount(0);
  });
}
