import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { companionItem, createCompanionMock } from '../fixtures/companionFixtures';

// Today's failed scheduled jobs (owner, 2026-12-02): a group of them offers
// Retry all in its trailing slot, each job's row its own ↻, and a retried
// row reads "Retrying…" in place of its error.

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

const job = (id: string, name: string, ago: number) => companionItem(`cmi-${id}`, `Scheduled job "${name}" failed`, {
  source: 'michi', subtype: 'michi_scheduled_failed', severity: 'digest', status: 'seen', itemKey: `michi:job:job-${id}`, version: `run-${id}`,
  summary: 'stream disconnected before completion: failed to load AWS credentials', changedAt: Date.now() - ago,
  facts: { jobId: `job-${id}`, runId: `run-${id}`, workspaceId: 'ws-work', status: 'failed' },
  target: { kind: 'node', workspaceId: 'ws-work', nodeId: `node-${id}` },
});

async function boot(page: Page, retried: string[]) {
  const companion = createCompanionMock({
    items: [job('a', '外部跟进：每日检查并提醒', 8 * 3_600_000), job('b', '每日代码检查与修复', 7 * 3_600_000), job('c', '频道摘要日报', 7 * 3_600_000)],
  });
  await page.addInitScript(() => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1 }));
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:companion:opened', '1');
  });
  await installMockApi(page, {
    workspaces: [workspace],
    custom: async (route) => {
      const path = new URL(route.request().url()).pathname;
      const retry = path.match(/^\/api\/scheduled-jobs\/([^/]+)\/retry$/);
      if (retry && route.request().method() === 'POST') {
        retried.push(decodeURIComponent(retry[1]));
        await route.fulfill({ status: 202, json: { state: retried.length > 2 ? 'queued' : 'started' } });
        return true;
      }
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
  await expect(today.locator('.companion-row')).toHaveCount(1);
  return today;
}

test('a group of failed jobs retries all of them, and each row says Retrying', async ({ page }, testInfo) => {
  const retried: string[] = [];
  const today = await boot(page, retried);
  const group = today.locator('.companion-row');
  await expect(group.locator('.companion-row__side').getByRole('button', { name: 'Retry all (3): 3 scheduled jobs failed' })).toBeVisible();
  await group.getByRole('button', { name: '3 scheduled jobs failed', exact: true }).click();
  await expect(today.locator('.companion-line')).toHaveCount(3);
  await page.mouse.move(0, 0);
  await today.screenshot({ path: testInfo.outputPath('today-failed-jobs.png') });

  // Under a pointer the row's bar covers its trailing slot, so the bar carries Retry all too.
  await group.locator('.companion-row__head').hover();
  await group.getByRole('toolbar', { name: 'Actions' }).getByRole('button', { name: 'Retry all (3): 3 scheduled jobs failed' }).click();
  await expect.poll(() => [...retried].sort()).toEqual(['job-a', 'job-b', 'job-c']);
  await expect(today.locator('.companion-line').getByText('Retrying…')).toHaveCount(3);
  await page.mouse.move(0, 0);
  await today.screenshot({ path: testInfo.outputPath('today-retrying.png') });
});
