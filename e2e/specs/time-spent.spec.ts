import { expect, test } from '@playwright/test';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';
import { COMPOSER_EDITOR, openSettings } from '../fixtures/shell';

// Time spent: the shell tells the tracker which item is in front of the
// user, the tracker beats for it and ends it on leaving, and Settings › Time
// lists what the backend counted (owner's choices of 2026-12-01:
// one statistic, no timer on panes, under Settings › Data).

interface Beat { windowId: string; item: { key: string; kind: string; title: string; workspaceId: string | null }; end?: { idleMs: number } }

const M = 60_000;

test.use({ viewport: { width: 1440, height: 900 } });

test('a focused chat counts for its thread, and Settings › Time lists the time', async ({ page }, testInfo) => {
  const beats: Beat[] = [];
  await installMockApi(page, { custom: async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^.*\/api/, '');
    if (request.method() === 'POST' && path === '/profile/time/beat') {
      beats.push(request.postDataJSON() as Beat);
      await route.fulfill({ status: 204 });
      return true;
    }
    if (request.method() === 'GET' && path === '/profile/time') {
      const to = Number(new URL(request.url()).searchParams.get('to'));
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({
        from: to - 3 * 60 * M, to, totalMs: 107 * M,
        items: [
          { key: 'thread:root', kind: 'thread', title: 'Plan the release checklist', workspaceId: null, ms: 72 * M },
          { key: 'mock:today-refresh', kind: 'mock', title: 'today-refresh', workspaceId: null, ms: 30 * M },
          { key: 'today', kind: 'today', title: 'Today', workspaceId: null, ms: 5 * M },
        ],
        spans: [
          { key: 'thread:root', start: to - 150 * M, end: to - 100 * M },
          { key: 'mock:today-refresh', start: to - 100 * M, end: to - 70 * M },
          { key: 'thread:root', start: to - 60 * M, end: to - 38 * M },
          { key: 'today', start: to - 20 * M, end: to - 15 * M },
        ],
      }) });
      return true;
    }
    return false;
  } });
  await bootWithWorkspace(page, 'Time spent');
  await page.locator(COMPOSER_EDITOR).first().fill('Plan the release checklist');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect(page.locator('.terminal-dashboard .pane-entry-surface')).toBeVisible();

  await expect.poll(() => beats.find((beat) => !beat.end)?.item.kind).toBe('thread');
  const thread = beats.find((beat) => !beat.end)!;
  expect(thread.item.key).toMatch(/^thread:/);
  expect(thread.item.title).toBe('Plan the release checklist');

  // Settings over the Dashboard ends the thread's span at once.
  const settings = await openSettings(page, 'Time');
  await expect.poll(() => beats.some((beat) => beat.item.key === thread.item.key && beat.end?.idleMs === 0)).toBe(true);

  const card = settings.locator('.time-pane');
  await expect(card.getByRole('listitem')).toHaveCount(3);
  await expect(card.getByRole('listitem').first()).toContainText('1h 12m');
  await expect(card.getByRole('img', { name: 'When time was counted today' }).locator('i')).toHaveCount(4);
  await card.scrollIntoViewIfNeeded();
  await page.evaluate(() => document.fonts.ready);
  await card.screenshot({ path: testInfo.outputPath('time-card.png') });
  await card.getByRole('radio', { name: 'Workspace' }).click();
  await expect(card.getByRole('listitem')).toHaveCount(1);
});
