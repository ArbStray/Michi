import { expect, test, type Locator, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { companionItem, createCompanionMock, type CompanionMockController } from '../fixtures/companionFixtures';

// Today's rows when the user acts on one (design-ba/g3 #sec-today, owner
// 2026-11-30, TR-28): the row the user marked done (the hover bar's ✓, the D
// key) goes at once from the list and collapses as an inert ghost (height
// over DUR.collapse, opacity over DUR.soft) so the rows under it glide up;
// Undo brings it back with TRANSITION.enter. Under reduced motion the ghost
// only fades and its height goes at once.

const runs = { runtimeId: 'mock', providerId: null, modelId: null, reasoning: null };
const assistant = {
  nodeId: 'companion-node', treeId: 'tree-companion', workspaceId: 'ws-assistant',
  settings: runs, conversation: runs, conversationFollowsGlobal: true, supportedRuntimes: ['mock'],
};
const workspace = {
  workspace: { id: 'ws-assistant', name: 'Assistant', created_at: 1, settings: JSON.stringify({ system: 'assistant' }), active_tree_id: 'tree-companion' },
  trees: [{ id: 'tree-companion', workspace_id: 'ws-assistant', root_node_id: 'companion-node', name: 'Companion', created_at: 1, archived_at: null }],
  nodes: [{ id: 'companion-node', workspace_id: 'ws-assistant', tree_id: 'tree-companion', kind: 'chat', title: 'Companion', runtime_id: 'mock', status: 'idle', created_at: 1 }],
  messages: [{ id: 'a-1', node_id: 'companion-node', role: 'assistant', seq: 0, content: 'Hi.' }], edges: [], contexts: [], artifacts: [],
};

/** Three rows that need the user, each of its own kind so none group. */
function items() {
  return [
    companionItem('cmi-pipe', 'Pipeline MyService is blocked', {
      source: 'pipeline', subtype: 'pipeline_blocked', itemKey: 'pipeline:MyService', status: 'seen', summary: '1 failed prod deployment',
      facts: { pipeline: 'MyService', failing: true, failingProd: true }, target: { kind: 'url', url: 'https://builds.example.com/pipelines/MyService' },
    }),
    companionItem('cmi-cr', 'CR-123456 needs attention', { status: 'seen', summary: '2 unresolved comments on revision 3', facts: { cr: 'CR-123456', threadsAwaitingYou: 2 } }),
    companionItem('cmi-ask', 'Fix the flaky test', {
      source: 'michi', subtype: 'michi_waiting', status: 'seen', itemKey: 'michi:node-1', summary: 'Which test first?',
      facts: { wait: 'question' }, target: { kind: 'url', url: 'https://localhost/ws-work' },
    }),
  ];
}

async function boot(page: Page, companion: CompanionMockController, count = 3, reduceMotion = false) {
  await page.addInitScript((reduceMotion) => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, reduceMotion }));
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:companion:opened', '1');
  }, reduceMotion);
  await installMockApi(page, {
    workspaces: [workspace],
    custom: async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/assistant') { await route.fulfill({ json: assistant }); return true; }
      if (path === '/api/workspaces/ws-assistant') { await route.fulfill({ json: workspace }); return true; }
      if (path.startsWith('/api/workspaces/ws-assistant/trees/') && path.endsWith('/messages')) { await route.fulfill({ json: { messages: workspace.messages } }); return true; }
      return companion.handle(route);
    },
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.locator('.home-page')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Shift+J');
  const today = page.getByRole('complementary', { name: 'Michi', exact: true }).getByRole('tabpanel', { name: 'Today' });
  await expect(today.locator('.companion-row')).toHaveCount(count);
  return today;
}

interface Frame { t: number; rows: Record<string, { top: number; height: number; opacity: number; leaving: boolean; inert: boolean }> }

/** Records every Today row each frame until `read` is called. */
async function record(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__frames = [];
    w.__stop = false;
    const t0 = performance.now();
    const tick = () => {
      const rows: Frame['rows'] = {};
      for (const el of document.querySelectorAll<HTMLElement>('.companion-today .companion-row')) {
        const box = el.getBoundingClientRect();
        rows[el.dataset.itemId!] = { top: box.top, height: box.height, opacity: Number(getComputedStyle(el).opacity), leaving: el.hasAttribute('data-leaving'), inert: el.hasAttribute('inert') };
      }
      w.__frames.push({ t: performance.now() - t0, rows });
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

/** The distinct values one row's measure passed through, rounded. */
const path = (frames: Frame[], id: string, key: 'top' | 'height' | 'opacity') => frames
  .filter((f) => f.rows[id]).map((f) => Math.round(f.rows[id][key] * (key === 'opacity' ? 100 : 1)) / (key === 'opacity' ? 100 : 1))
  .filter((v, i, all) => i === 0 || v !== all[i - 1]);

/** The row right under `id` in the first frame. */
const below = (frames: Frame[], id: string): string => {
  const rows = frames[0].rows;
  const under = Object.keys(rows).filter((other) => rows[other].top > rows[id].top).sort((a, b) => rows[a].top - rows[b].top);
  expect(under.length, `a row under ${id}`).toBeGreaterThan(0);
  return under[0];
};

const oneWayDown = (values: number[], what: string) => values.slice(1).forEach((v, i) => expect(v, `${what}: frame ${i + 1} moves one way`).toBeLessThanOrEqual(values[i]));

async function hoverDone(today: Locator, id: string): Promise<Locator> {
  await today.locator(`[data-item-id="${id}"] .companion-row__head`).hover({ position: { x: 24, y: 16 } });
  const bar = today.page().getByRole('toolbar', { name: 'Actions' });
  await expect(bar).toBeVisible();
  return bar.getByRole('button', { name: /^Done: / });
}

test('a row marked done collapses as an inert ghost while the rows under it glide up, and Undo brings it back entering', async ({ page }) => {
  const companion = createCompanionMock({ items: items() });
  const today = await boot(page, companion);
  const order = await today.locator('.companion-row').evaluateAll((els) => els.map((el) => el.getAttribute('data-item-id')!));
  const first = 'cmi-ask';
  expect(order).toContain(first);
  const done = await hoverDone(today, first);
  const read = await record(page);
  await done.click();
  await expect.poll(() => companion.actions.map(({ id, body }) => [id, body.action])).toEqual([[first, 'dismiss']]);
  await expect(today.locator('.companion-row')).toHaveCount(2);
  await page.waitForTimeout(100);
  const frames = await read();
  const ghost = frames.filter((f) => f.rows[first]?.leaving);
  expect(ghost.length, 'the row stays as a ghost while it collapses').toBeGreaterThanOrEqual(3);
  expect(ghost.every((f) => f.rows[first].inert), 'the ghost is inert from its first frame').toBe(true);
  const heights = path(ghost, first, 'height');
  expect(heights.length, 'heights between its own and 0').toBeGreaterThanOrEqual(4);
  oneWayDown(heights, 'height');
  expect(heights.at(-1)).toBeLessThanOrEqual(1);
  const opacities = path(ghost, first, 'opacity');
  expect(opacities.length, 'the ghost fades through frames').toBeGreaterThanOrEqual(3);
  oneWayDown(opacities, 'opacity');
  // The row under it rides up on the ghost's height, through the frames between.
  const risen = path(frames, below(frames, first), 'top');
  expect(risen.length, 'the row below glides up').toBeGreaterThanOrEqual(4);
  oneWayDown(risen, 'the row below');
  // At the short end: the collapse is DUR.collapse (160 ms), not a long goodbye.
  expect(ghost.at(-1)!.t - ghost[0].t).toBeLessThan(320);

  // Undo: the row comes back where it was, entering (opacity through frames, a 4 px rise).
  const readBack = await record(page);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => companion.actions.map(({ id, body }) => [id, body.action])).toEqual([[first, 'dismiss'], [first, 'restore']]);
  await expect(today.locator('.companion-row')).toHaveCount(3);
  await expect.poll(() => today.locator(`[data-item-id="${first}"]`).evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length)).toBe(0);
  await page.waitForTimeout(100);
  const back = await readBack();
  const fade = path(back, first, 'opacity');
  expect(fade[0], 'starts out of sight').toBeLessThanOrEqual(0.2);
  expect(fade.at(-1)).toBe(1);
  expect(fade.length, 'fades in through frames').toBeGreaterThanOrEqual(3);
  const tops = path(back, first, 'top');
  expect(tops[0], 'rises 4 px into place').toBeGreaterThan(tops.at(-1)!);
  expect(tops[0] - tops.at(-1)!).toBeLessThanOrEqual(5);
  expect(await today.locator('.companion-row').evaluateAll((els) => els.map((el) => el.getAttribute('data-item-id')))).toEqual(order);
});

test('the D key marks a row done with the same collapse as the pointer', async ({ page }) => {
  const companion = createCompanionMock({ items: items() });
  const today = await boot(page, companion);
  await page.mouse.move(400, 800);
  const second = (await today.locator('.companion-row').nth(1).getAttribute('data-item-id'))!;
  await today.locator(`[data-item-id="${second}"] .companion-hit`).focus();
  const read = await record(page);
  await page.keyboard.press('d');
  await expect.poll(() => companion.actions.map(({ id, body }) => [id, body.action])).toEqual([[second, 'dismiss']]);
  await expect(today.locator('.companion-row')).toHaveCount(2);
  await page.waitForTimeout(100);
  const frames = await read();
  await expect(today.locator(`[data-item-id="${below(frames, second)}"] .companion-hit`)).toBeFocused();
  const ghost = frames.filter((f) => f.rows[second]?.leaving);
  expect(ghost.every((f) => f.rows[second].inert), 'the ghost is inert').toBe(true);
  const heights = path(ghost, second, 'height');
  expect(heights.length, 'heights between its own and 0').toBeGreaterThanOrEqual(4);
  oneWayDown(heights, 'height');
  expect(path(frames, below(frames, second), 'top').length, 'the row below glides up').toBeGreaterThanOrEqual(4);
});

test('the last Today row collapses, leaves focus on the heading, and enters on Undo', async ({ page }) => {
  const item = items()[2];
  const today = await boot(page, createCompanionMock({ items: [item] }), 1);
  const read = await record(page);
  await today.locator('.companion-hit').press('t');
  await expect(today.locator('.companion-row')).toHaveCount(0);
  expect(path((await read()).filter(f => f.rows[item.id]?.leaving), item.id, 'height').length).toBeGreaterThan(2);
  await expect(today.getByRole('heading').first()).toBeFocused();
  const readBack = await record(page);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(today.locator('.companion-row')).toHaveCSS('opacity', '1');
  expect(path(await readBack(), item.id, 'opacity').length).toBeGreaterThan(2);
});

for (const trigger of ['os', 'setting']) test(`under reduced motion (${trigger}) the row is gone at once: no ghost fading, no height closing`, async ({ page }) => {
  // Motion reads the OS setting when an element mounts, so it is set before the page loads.
  if (trigger === 'os') await page.emulateMedia({ reducedMotion: 'reduce' });
  const companion = createCompanionMock({ items: items() });
  const today = await boot(page, companion, 3, trigger === 'setting');
  const first = await today.locator('.companion-row').first().getAttribute('data-item-id');
  const done = await hoverDone(today, first!);
  const read = await record(page);
  await done.click();
  await expect(today.locator('.companion-row')).toHaveCount(2);
  await page.waitForTimeout(200);
  const frames = await read();
  const ghost = frames.filter((f) => f.rows[first!]?.leaving);
  // Motion takes a skipped exit out a frame or two after the click.
  expect(ghost.length, 'no ghost stays').toBeLessThanOrEqual(3);
  expect(path(ghost, first!, 'height').length, 'the height goes at once').toBeLessThanOrEqual(2);
  expect(ghost.map((f) => f.rows[first!].opacity).filter((opacity) => opacity > 0 && opacity < 1), 'no frame of a fade').toEqual([]);
  expect(path(frames, below(frames, first!), 'top').length, 'the row below lands at once').toBeLessThanOrEqual(2);
});
