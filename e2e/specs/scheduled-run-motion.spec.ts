import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openArea } from '../fixtures/shell';

/**
 * A Scheduled row's run icon (clock → spinner) and last-run status (status
 * word with its dot, and the time) swap in place with the shared GlyphSwap
 * and LabelSwap (runs-sched-runswap-dark, approved 2026-11-30): the new value
 * fades in at once while the old one's opacity leaves linearly, so the slot
 * never goes dark between them. Under reduced motion the same fades run with
 * no scale or travel.
 */

const now = Date.now();
const job = (running: boolean) => ({
  id: 'job-1', workspaceId: 'ws-1', name: 'Nightly check', prompt: 'Check the nightly build.',
  schedule: { kind: 'every', everySeconds: 86_400 }, enabled: true, autoPaused: false,
  runtimeId: null, providerId: null, modelId: null, reasoning: null, permissionMode: 'trust',
  sessionMode: 'fresh', visibility: 'workspace', notify: true, timeoutSeconds: 1800, consecutiveFailures: 0,
  activeRunId: running ? 'run-2' : null, lastRunAt: running ? now : now - 3_600_000, nextRunAt: now + 86_400_000,
  lastStatus: 'succeeded', lastError: null, persistentNodeId: null, createdAt: 1, updatedAt: 1,
});

const slots = ['icon', 'status', 'time'] as const;
type Slot = typeof slots[number];
interface Layer { opacity: number; shown: boolean; leaving: boolean; transform: string; scale: number; y: number }
type Frame = Record<Slot, Layer[]>;

async function boot(page: Page, reduce?: 'os' | 'pref') {
  let running = false;
  if (reduce === 'os') await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript((reduce) => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false, reduceMotion: reduce }));
    localStorage.setItem('michi:migrated', '1');
  }, reduce === 'pref');
  await installMockApi(page, {
    workspaces: [{
      workspace: { id: 'ws-1', name: 'Builds', active_tree_id: 't-user', created_at: 1 },
      trees: [{ id: 't-user', workspace_id: 'ws-1', root_node_id: 'n-user', created_at: 1, last_active_at: 1 }],
      nodes: [{ id: 'n-user', kind: 'chat', workspace_id: 'ws-1', tree_id: 't-user', title: 'Release notes', status: 'idle', created_at: 1 }],
      edges: [],
      messages: [{ id: 'u0', node_id: 'n-user', role: 'user', content: 'Draft the release notes', seq: 0, created_at: 1 }],
      artifacts: [],
    }],
    custom: async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/meta-agent/overview') { await route.fulfill({ status: 404, json: { error: 'unavailable' } }); return true; }
      if (path === '/api/scheduled-jobs') {
        await route.fulfill({ json: { jobs: [job(running)], scheduler: { active: true, serviceMode: false, timezone: 'UTC' } } });
        return true;
      }
      if (path === '/api/scheduled-jobs/job-1/run') {
        running = true;
        await route.fulfill({ json: { id: 'run-2', jobId: 'job-1', workspaceId: 'ws-1', nodeId: 'n-run', treeId: 't-run', trigger: 'manual', status: 'running', scheduledFor: now, startedAt: now, finishedAt: null, summary: null, error: null } });
        return true;
      }
      if (path === '/api/scheduled-jobs/job-1/cancel') { running = false; await route.fulfill({ json: { cancelled: true } }); return true; }
      if (path === '/api/scheduled-jobs/job-1/runs') { await route.fulfill({ json: { runs: [] } }); return true; }
      return false;
    },
  });
  await page.goto('/');
  await expect(page.locator('.home-page')).toBeVisible();
  await openArea(page, 'scheduled');
  const row = page.locator('.sched-row').filter({ hasText: 'Nightly check' });
  await expect(row.locator('.sched-last-status')).toHaveText('Succeeded');
  return row;
}

const settled = (page: Page) => expect.poll(() => page.locator('.sched-row').first().evaluate((row) => ({
  animations: row.getAnimations({ subtree: true }).filter((a) => a.playState === 'running' && !(a instanceof CSSAnimation)).length,
  leaving: row.querySelectorAll('[data-leaving]').length,
}))).toEqual({ animations: 0, leaving: 0 });

/** Samples each swap layer until the caller stops recording. */
async function record(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__frames = [];
    w.__stop = false;
    const sample = (elements: Element[]) => elements.map((el) => {
      const { opacity, transform, display } = getComputedStyle(el);
      const matrix = new DOMMatrixReadOnly(transform === 'none' ? undefined : transform);
      return {
        opacity: Number(opacity),
        shown: display !== 'none',
        leaving: el.getAttribute('aria-hidden') === 'true',
        transform: matrix.isIdentity ? 'none' : transform,
        scale: matrix.a,
        y: matrix.f,
      };
    });
    const tick = () => {
      const row = document.querySelector<HTMLElement>('.sched-row');
      if (row) {
        const icons = [...row.querySelectorAll('.trash-row-icon > span > span')];
        const statuses = [...row.querySelectorAll('.sched-last-status')].map((el) => el.parentElement!);
        const times = [...row.querySelectorAll('.sched-last-time')].map((el) => el.parentElement!);
        w.__frames.push({ icon: sample(icons), status: sample(statuses), time: sample(times) });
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

function expectLit(frames: Frame[], slot: Slot) {
  const brightest = frames.map((frame) => Math.max(0, ...frame[slot].map((layer) => layer.opacity)));
  expect(Math.min(...brightest), `${slot} stays lit throughout the swap`).toBeGreaterThanOrEqual(0.5);
}

function expectMotion(frames: Frame[]) {
  for (const slot of slots) {
    expectLit(frames, slot);
    const visible = frames.flatMap((frame) => frame[slot]).filter((layer) => layer.opacity > 0);
    const intermediate = slot === 'icon'
      ? visible.map((layer) => layer.scale).filter((scale) => scale > 0.5 && scale < 1)
      : visible.map((layer) => layer.y).filter((y) => Math.abs(y) > 0 && Math.abs(y) < 4);
    expect(new Set(intermediate).size, `${slot} passes through intermediate transforms`).toBeGreaterThan(1);
  }
}

test('Run now and Stop swap the clock, the status and the time in place without the slot going dark', async ({ page }) => {
  const row = await boot(page);
  await expect(row.locator('.sched-last-time')).toHaveText('1h ago');

  let stop = await record(page);
  await row.getByRole('button', { name: 'Run Nightly check now' }).click();
  await expect(row.locator('.sched-last-status:not([data-leaving] *)')).toHaveText('Running');
  await expect(row.locator('.sched-spin')).toHaveCount(1);
  await settled(page);
  let frames = await stop();
  expect(frames.length, 'frames recorded').toBeGreaterThanOrEqual(5);
  // Chromium 2026-11-30: icon 0.78–0.82, status and time 0.66–0.72 at the dimmest frame. The hand-written RunSwap
  // fed the new glyph's opacity from a spring (slow from rest) under an eased 110 ms exit: its icon went to 0.23;
  // its words, both legs eased over 120 ms, to 0.61–0.64.
  expectMotion(frames);

  stop = await record(page);
  await row.getByRole('button', { name: 'Stop Nightly check' }).click();
  await expect(row.locator('.sched-last-status:not([data-leaving] *)')).toHaveText('Succeeded');
  await expect(row.locator('.sched-spin')).toHaveCount(0);
  await settled(page);
  frames = await stop();
  expectMotion(frames);
  // The old word is out of reach while it leaves, and gone once it has.
  await expect(row.locator('.sched-last-status')).toHaveCount(1);
});

for (const [trigger, reduce] of [['the OS setting', 'os'], ['Settings › Reduce motion', 'pref']] as const) {
  test(`under reduced motion from ${trigger}, each swap is one frame: never empty, never doubled, and nothing fades, scales or travels`, async ({ page }) => {
    const row = await boot(page, reduce);
    const stop = await record(page);
    await row.getByRole('button', { name: 'Run Nightly check now' }).click();
    await expect(row.locator('.sched-last-status:not([data-leaving] *)')).toHaveText('Running');
    await expect(row.locator('.sched-spin')).toHaveCount(1);
    await settled(page);
    const frames = await stop();
    expect(frames.length, 'frames recorded').toBeGreaterThanOrEqual(3);
    for (const slot of slots) {
      // What is drawn each frame: the old layer is out of the layout in the commit that mounts the new one.
      const drawn = frames.map((frame) => frame[slot].filter((layer) => layer.shown && layer.opacity > 0));
      expect.soft([...new Set(drawn.map((layers) => layers.length))], `${slot} holds exactly one layer every frame`).toEqual([1]);
      expect.soft(drawn.flat().filter((layer) => layer.opacity < 1), `${slot} never fades`).toEqual([]);
      expect.soft([...new Set(drawn.flat().map((layer) => layer.transform))], `${slot} stays in place`).toEqual(['none']);
    }
  });
}
