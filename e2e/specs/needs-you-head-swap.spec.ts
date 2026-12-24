import { expect, test, type Page } from '@playwright/test';
import { installMockApi, sseBody, type SseEvent } from '../fixtures/mockApi';
import { approvalArmed } from '../fixtures/approvalArm';

// The Needs-you corner card when its head moves on (design-ba/g1
// #agent-notice-head-swap, owner 2026-11-30): the old head block (title,
// question, command, buttons) fades out linearly while the next one fades in
// at once, both lit the whole way (no dark frame), and the card's height
// settles from where it was over DUR.move on EASE.drawer. Under reduced motion
// the fade stays and the height changes at once.

const NOW = Date.UTC(2026, 10, 26, 9, 0, 0);
const MINUTE = 60_000;
const workspaceId = 'swap-ws';

interface Waiting { id: string; title: string; waited: number; event: string; data: object }

const waiting: readonly Waiting[] = [
  // An approval with a long command at the head; a question with no detail behind it: the card gets shorter.
  { id: 'push', title: 'Push dev', waited: 40 * MINUTE, event: 'permission_request', data: { requestId: 3, title: 'Approve Bash?',
    detail: 'npm test -w frontend -- src/components/terminal/agentBlockMotion.test.tsx\n  in ~/src/Michi\nthen git push origin dev', options: [
      { optionId: 'deny', name: 'Deny', kind: 'reject_once' }, { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
    ] } },
  { id: 'report', title: 'Weekly report', waited: 8 * MINUTE, event: 'user_input_request', data: { requestId: 1, questions: [{ question: 'Send it now?', options: [], multiSelect: false }] } },
];

async function boot(page: Page, reduce?: 'os' | 'setting', interrupted = false) {
  const answered: string[] = [];
  await page.clock.install({ time: NOW });
  await page.setViewportSize({ width: 1440, height: 900 });
  if (reduce === 'os') await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript((reduceMotion) => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, reduceMotion }));
    localStorage.setItem('michi:migrated', '1');
  }, reduce === 'setting');
  await installMockApi(page, {
    workspaces: [{
      workspace: { id: workspaceId, name: 'Waiting work', active_tree_id: 'tree-push', created_at: 1 },
      trees: waiting.map(({ id, title }) => ({ id: `tree-${id}`, workspace_id: workspaceId, root_node_id: id, name: title, created_at: 1, last_active_at: 1 })),
      nodes: waiting.map(({ id, title }) => ({
        id, kind: 'chat', workspace_id: workspaceId, tree_id: `tree-${id}`, acp_session_id: id, runtime_id: 'mock',
        title, status: 'streaming', created_at: 1, last_applied_turn_id: `turn-${id}`, last_applied_seq: 4,
      })),
      edges: [],
      messages: waiting.flatMap(({ id }) => [
        { id: `u-${id}`, node_id: id, role: 'user', content: 'Go on', seq: 0, created_at: 1 },
        { id: `a-${id}`, node_id: id, role: 'assistant', content: 'Working on it.', seq: 1, created_at: 2 },
      ]),
      artifacts: [],
    }],
    custom: async (route) => {
      const path = new URL(route.request().url()).pathname.replace(/^.*\/api/, '');
      if (interrupted && path === '/interrupted-turns') {
        await route.fulfill({ json: { items: [{ turnId: 'stopped', nodeId: 'stopped-elsewhere', workspaceId,
          workspaceName: 'Waiting work', title: 'Stopped task', interruptedAt: NOW }] } });
        return true;
      }
      const response = /^\/chats\/([^/]+)\/permission-response$/.exec(path);
      if (response && route.request().method() === 'POST') {
        answered.push(response[1]);
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
        return true;
      }
      const ended = answered.find((id) => path === `/chats/${id}/stream`);
      if (ended) {
        const done = { event: 'done', data: { stopReason: 'end_turn', turnId: `turn-${ended}`, seq: 5, assistantId: `a-${ended}`, observedAt: NOW } } as unknown as SseEvent;
        await route.fulfill({ status: 200, contentType: 'text/event-stream', body: sseBody([done]) });
        return true;
      }
      const conversation = waiting.find(({ id }) => path === `/chats/${id}/stream`);
      if (!conversation) return false;
      const frame = { event: conversation.event, data: {
        ...conversation.data, turnId: `turn-${conversation.id}`, seq: 5, assistantId: `a-${conversation.id}`, observedAt: NOW - conversation.waited,
      } } as unknown as SseEvent;
      await route.fulfill({ status: 200, contentType: 'text/event-stream', body: sseBody([frame]) });
      return true;
    },
  });
  await page.goto('/');
  const corner = page.getByRole('region', { name: 'Needs you queue', exact: true });
  await expect(corner.getByRole('heading', { name: 'Push dev' })).toBeVisible();
  await expect(corner.locator('.ask-notice-detail')).toBeVisible();
  await expect.poll(() => corner.evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length)).toBe(0);
  return corner;
}

interface Frame { t: number; height: number; headInk: number; inPlace: boolean; leaving: number; settling: boolean; inertLeaving: boolean }

/** Records the card every frame until `read` is called. */
async function record(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__frames = [];
    w.__stop = false;
    const t0 = performance.now();
    const tick = () => {
      const card = document.querySelector<HTMLElement>('.ask-notice');
      if (card) {
        const layers = [...card.querySelectorAll<HTMLElement>('.ask-notice-head .shell-notice-head')].map(header => header.parentElement!);
        const leaving = layers.filter((el) => el.hasAttribute('data-leaving'));
        w.__frames.push({
          t: performance.now() - t0,
          height: card.getBoundingClientRect().height,
          // The brightest head block on screen: the one the user sees.
          headInk: Math.max(0, ...layers.filter((el) => getComputedStyle(el).display !== 'none').map((el) => Number(getComputedStyle(el).opacity))),
          inPlace: layers.every(el => {
            const transform = getComputedStyle(el).transform;
            return transform === 'none' || new DOMMatrixReadOnly(transform).isIdentity;
          }),
          leaving: leaving.length,
          settling: card.hasAttribute('data-height-settling'),
          inertLeaving: leaving.every((el) => el.hasAttribute('inert')),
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

const distinct = (values: number[]) => values.map((v) => Math.round(v * 10) / 10).filter((v, i, all) => i === 0 || v !== all[i - 1]);

test('answering the head cross-fades the next item in without a dark frame, and the card settles to its height', async ({ page }) => {
  const corner = await boot(page);
  const before = (await corner.boundingBox())!.height;
  // The arm delay passes before the frames are recorded, so the window observed is the swap alone.
  await approvalArmed(page);
  const read = await record(page);
  await corner.getByRole('button', { name: 'Allow once' }).click();
  await expect(corner.getByRole('heading', { name: 'Weekly report' })).toBeVisible();
  await expect(corner.locator('.ask-notice-detail')).toHaveCount(0);
  await expect.poll(() => corner.evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length)).toBe(0);
  await page.waitForTimeout(100);
  const frames = await read();
  const after = (await corner.boundingBox())!.height;
  expect(after, 'the question is shorter than the approval').toBeLessThan(before - 20);
  // The height passes through the frames between, one way, over DUR.move.
  const heights = distinct(frames.map((f) => f.height));
  expect(heights[0]).toBeCloseTo(before, 0);
  expect(heights.at(-1)).toBeCloseTo(after, 0);
  expect(heights.length, 'heights between the two').toBeGreaterThanOrEqual(5);
  heights.slice(1).forEach((h, i) => expect(h, `frame ${i + 1} moves one way`).toBeLessThanOrEqual(heights[i] + 0.1));
  expect(frames.some((f) => f.settling)).toBe(true);
  const settling = frames.filter((f) => f.settling);
  expect(settling.at(-1)!.t - settling[0].t).toBeLessThan(400);
  // Never dark: the brightest head block never drops far (Chromium: about .75 at the one frame before the new block starts).
  expect(Math.min(...frames.map((f) => f.headInk)), 'the head never fades out before its successor shows').toBeGreaterThanOrEqual(0.5);
  // The old block stays a while as an inert ghost, then goes.
  expect(frames.some((f) => f.leaving === 1)).toBe(true);
  expect(frames.every((f) => f.inertLeaving), 'the leaving head is inert').toBe(true);
  expect(frames.every(f => f.inPlace), 'both head layers stay in place').toBe(true);
  expect(frames.at(-1)!.leaving).toBe(0);
  await expect(corner.locator('[data-leaving]')).toHaveCount(0);
  expect(await corner.evaluate((el) => el.hasAttribute('data-height-settling'))).toBe(false);
});

for (const trigger of ['os', 'setting'] as const) test(`under reduced motion (${trigger}) the head and the height change at once: no fade, never dark`, async ({ page }) => {
  const corner = await boot(page, trigger);
  // The arm delay passes before the frames are recorded, so the window observed is the swap alone.
  await approvalArmed(page);
  const read = await record(page);
  await corner.getByRole('button', { name: 'Allow once' }).click();
  await expect(corner.getByRole('heading', { name: 'Weekly report' })).toBeVisible();
  await page.waitForTimeout(300);
  const frames = await read();
  expect(distinct(frames.map((f) => f.height)).length, 'one jump, no heights between').toBeLessThanOrEqual(2);
  expect(frames.some((f) => f.settling)).toBe(false);
  // The new head is at full ink in the frame the old one goes: nothing between.
  expect([...new Set(frames.map((f) => f.headInk))], 'the head is at full ink every frame').toEqual([1]);
  expect(frames.at(-1)!.leaving).toBe(0);
});


test('shrinking the first card glides the next notice directly to its new place', async ({ page }) => {
  const corner = await boot(page, undefined, true);
  const survivor = page.getByRole('region', { name: 'Interrupted tasks' });
  await expect(survivor).toBeVisible();
  const positions = await survivor.evaluate(async node => {
    const before = node.getBoundingClientRect().top;
    document.querySelector<HTMLButtonElement>('[aria-label="Shrink Needs you"]')!.click();
    const samples = [before];
    for (let frame = 0; frame < 30; frame++) {
      await new Promise(requestAnimationFrame);
      samples.push(node.getBoundingClientRect().top);
    }
    return samples;
  });
  await expect(corner).toHaveCount(0);
  const start = positions[0], end = positions.at(-1)!;
  expect(start - end).toBeGreaterThan(10);
  expect(positions.filter(y => y < start - 1 && y > end + 1).length).toBeGreaterThan(1);
  expect(Math.min(...positions)).toBeGreaterThanOrEqual(end - 1);
});
