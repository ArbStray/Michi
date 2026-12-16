import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openArea } from '../fixtures/shell';

const now = Date.now();
const HOUR = 3_600_000;

function job(id: string, name: string, overrides: Record<string, unknown>) {
  return {
    id, workspaceId: 'ws-1', name, prompt: name, schedule: { kind: 'cron', expression: '0 9 * * 1-5', timezone: null },
    enabled: true, autoPaused: false, runtimeId: null, providerId: null, modelId: null, reasoning: null, permissionMode: 'trust',
    sessionMode: 'fresh', notify: true, timeoutSeconds: 1800, consecutiveFailures: 0, activeRunId: null,
    lastRunAt: now - 2 * HOUR, nextRunAt: now + 3 * HOUR, lastStatus: 'succeeded', lastError: null,
    persistentNodeId: null, createdAt: 1, updatedAt: 1, ...overrides,
  };
}

function run(jobId: string, index: number, overrides: Record<string, unknown> = {}) {
  const startedAt = now - (index + 1) * 24 * HOUR;
  return {
    id: `${jobId}-r${index}`, jobId, workspaceId: 'ws-1', nodeId: null, treeId: null, trigger: 'scheduled', status: 'succeeded',
    scheduledFor: startedAt, startedAt, finishedAt: startedAt + 60_000, summary: null, error: null, ...overrides,
  };
}

const JOBS = [
  job('late', 'Standup notes', {}),
  job('skip', 'Nightly backup', { schedule: { kind: 'cron', expression: '0 2 * * *', timezone: null },
    lastError: 'Skipped the 02:00 run: the last run was still running' }),
  job('paused', 'Weekly review', { schedule: { kind: 'cron', expression: '0 10 * * 1', timezone: null }, enabled: false, nextRunAt: null }),
  job('auth', 'Sync tickets', { schedule: { kind: 'every', everySeconds: 7200 }, enabled: false, nextRunAt: null, lastStatus: 'failed',
    lastError: 'Auth credentials expired. Run ssh-add' }),
  job('failing', 'Check deploys', { schedule: { kind: 'every', everySeconds: 1800 }, autoPaused: true, nextRunAt: null, lastStatus: 'failed',
    consecutiveFailures: 5, lastError: 'Run failed. Paused after 5 failed runs in a row.' }),
  job('fine', 'Morning digest', {}),
];

const RUNS: Record<string, unknown[]> = {
  late: [run('late', 0, { lateNote: 'Scheduled for 09:00, ran 42 min late' }), run('late', 1), run('late', 2), run('late', 3, { status: 'failed' }), run('late', 4)],
  skip: [run('skip', 0), run('skip', 1), run('skip', 2), run('skip', 3), run('skip', 4)],
  paused: [run('paused', 0), run('paused', 1, { status: 'cancelled' }), run('paused', 2, { status: 'interrupted' })],
  auth: [run('auth', 0, { status: 'failed' }), run('auth', 1), run('auth', 2)],
  failing: [0, 1, 2, 3, 4].map((index) => run('failing', index, { status: index === 4 ? 'succeeded' : 'failed' })),
  fine: [run('fine', 0), run('fine', 1), run('fine', 2), run('fine', 3), run('fine', 4)],
};

async function boot(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false, reduceMotion: true }));
    localStorage.setItem('michi:migrated', '1');
  });
  await installMockApi(page, {
    workspaces: [{ workspace: { id: 'ws-1', name: 'Michi', created_at: 1 }, trees: [], nodes: [], edges: [], messages: [], contexts: [], artifacts: [] }],
    custom: async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/scheduled-jobs') {
        await route.fulfill({ json: { jobs: JOBS, scheduler: { active: true, serviceMode: true, timezone: 'UTC' } } });
        return true;
      }
      const runs = /^\/api\/scheduled-jobs\/([^/]+)\/runs$/.exec(path);
      if (runs) {
        await route.fulfill({ json: { runs: RUNS[runs[1]] ?? [] } });
        return true;
      }
      return false;
    },
  });
  await page.goto('/');
  await openArea(page, 'scheduled');
  await expect(page.getByRole('button', { name: 'Open Standup notes', exact: true })).toBeVisible();
  await expect(page.locator('.sched-row', { hasText: 'Morning digest' }).locator('.sched-strip')).toBeAttached();
  await page.evaluate(() => document.fonts.ready);
}

const row = (page: Page, name: string) => page.locator('.sched-row', { has: page.getByRole('button', { name: `Open ${name}`, exact: true }) });
/** What a row's meta line shows: its rendered text, without the words CSS hides. */
const shown = async (page: Page, name: string) => (await row(page, name).locator('.trash-row-meta').innerText()).replace(/\n/g, '');

test('each row says why it ran late, skipped or paused, and ends in its recent runs', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  await expect.poll(() => shown(page, 'Standup notes')).toBe('Weekdays at 09:00 · Ran 42 min late');
  await expect.poll(() => shown(page, 'Nightly backup')).toBe('Daily at 02:00 · Skipped 02:00 · last run still going');
  await expect.poll(() => shown(page, 'Weekly review')).toBe('Mon at 10:00 · Paused');
  await expect.poll(() => shown(page, 'Sync tickets')).toBe('Every 2 hours · Paused · Signed out');
  await expect.poll(() => shown(page, 'Check deploys')).toBe('Every 30 minutes · Paused after repeated failures');
  await expect.poll(() => shown(page, 'Morning digest')).toBe('Weekdays at 09:00 · Next in 3h');
  await expect(row(page, 'Nightly backup').getByRole('img', { name: /^Recent runs: .*skipped$/ })).toBeVisible();
  await expect(row(page, 'Weekly review').locator('[data-mark="stopped"]')).toHaveCount(2);
  for (const name of ['Morning digest', 'Check deploys']) {
    await expect(row(page, name).locator('.sched-last-status')).toHaveText('');
  }
  const auth = row(page, 'Sync tickets').locator('.sched-next');
  expect(await auth.evaluate((el) => getComputedStyle(el).color)).toBe(await auth.evaluate((el) => {
    const probe = document.createElement('span'); probe.style.color = 'var(--term-waiting-text)'; el.append(probe);
    const color = getComputedStyle(probe).color; probe.remove(); return color;
  }));
  const strip = row(page, 'Morning digest').getByRole('img', { name: /^Recent runs:/ });
  await strip.hover();
  await expect(page.getByRole('tooltip')).toHaveText('Recent runs: succeeded, succeeded, succeeded, succeeded, succeeded');
  await page.mouse.move(0, 0);
  await expect(page.getByRole('tooltip')).toBeHidden();
  // The full sentence is the reason's tip.
  await row(page, 'Nightly backup').locator('.sched-next').hover();
  await expect(page.getByRole('tooltip')).toHaveText(/^Skipped the 02:00 run: the last run was still running · Next in /);
  await page.mouse.move(0, 0);
  await expect(page.getByRole('tooltip')).toBeHidden();
  if (process.env.E2E_SHOTS_DIR) await page.screenshot({ path: `${process.env.E2E_SHOTS_DIR}/scheduled-1440.png` });
});

test('a phone, without the last-run column, still says why in short words', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await boot(page);
  // A narrow window reached Scheduled through the sidebar overlay: close it to see the page.
  await page.keyboard.press('Escape');
  await expect(page.locator('.scheduled-side')).toBeHidden();
  await expect(row(page, 'Standup notes').locator('.sched-last')).toBeHidden();
  await expect(row(page, 'Standup notes').getByText('Ran 42 min late', { exact: true })).toBeVisible();
  await expect(row(page, 'Standup notes').getByText('Weekdays at 09:00', { exact: true })).toBeHidden();
  await expect(row(page, 'Nightly backup').getByText('Skipped 02:00 · still going', { exact: true })).toBeVisible();
  await expect(row(page, 'Nightly backup').getByText('Skipped 02:00 · last run still going', { exact: true })).toBeHidden();
  await expect(row(page, 'Morning digest').getByText('Weekdays at 09:00', { exact: true }), 'a row on schedule keeps its line').toBeVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  if (process.env.E2E_SHOTS_DIR) await page.screenshot({ path: `${process.env.E2E_SHOTS_DIR}/scheduled-390.png` });
  await context.close();
});
