import { expect, test } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';

test('a remote first screen opens while its full inventory is slow, then fills older threads without writes', async ({ page }) => {
  await page.clock.install();
  const connection = { id: 'first-screen', name: 'Build box', transport: 'ssh', sshHost: 'build+', hasToken: true, createdAt: 1, updatedAt: 1 };
  const prefix = '/api/backend-connections/first-screen/proxy';
  const workspace = {
    workspace: { id: 'ws', name: 'Remote project', active_tree_id: 'tree-a', created_at: Date.now() },
    trees: ['a', 'b'].map(id => ({ id: `tree-${id}`, workspace_id: 'ws', root_node_id: id, name: `Thread ${id.toUpperCase()}`, created_at: 1, last_active_at: 1 })),
    nodes: ['a', 'b'].map(id => ({ id, workspace_id: 'ws', tree_id: `tree-${id}`, title: `Thread ${id.toUpperCase()}`, kind: 'chat', status: 'idle', message_count: 1, created_at: 1 })),
    edges: [], messages: [], artifacts: [],
  };
  let releaseFull!: () => void;
  const fullRead = new Promise<void>(resolve => { releaseFull = resolve; });
  const reads: URL[] = [];
  const writes: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({
    onboardingCompletedAt: 1, sidebarCollapsed: false, sidebarView: 'structure',
    sidebarExpanded: { workspaces: { 'remote:first-screen:ws': true }, threads: {}, branches: {} },
  })));
  await installMockApi(page, { workspaces: [], custom: async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/backend-connections') {
      await route.fulfill({ json: { connections: [connection] } }); return true;
    }
    if (!url.pathname.startsWith(prefix)) return false;
    const path = url.pathname.slice(prefix.length);
    if (path.endsWith('/ui-commands/claim')) {
      await route.fulfill({ json: { request: null } }); return true;
    }
    if (route.request().method() !== 'GET' && /^\/(workspaces|nodes|node-ids)/.test(path)
      && !path.endsWith('/open-url/claim')) writes.push(path);
    if (path === '/workspaces/all') {
      reads.push(url);
      if (url.searchParams.has('firstTrees')) {
        await route.fulfill({ json: { workspaces: [{ ...workspace, trees: workspace.trees.slice(0, 1), nodes: workspace.nodes.slice(0, 1) }], partial: true } });
      } else {
        await fullRead;
        await route.fulfill({ json: { workspaces: [workspace] } });
      }
      return true;
    }
    if (path === '/workspaces/ws/trees/tree-a/messages') {
      await route.fulfill({ json: {
        messages: [{ id: 'm-a', node_id: 'a', role: 'user', content: 'Remote conversation is ready', seq: 0, created_at: 1 }],
        pages: [{ nodeId: 'a', total: 1, before: null }],
      } }); return true;
    }
    if (path === '/health') {
      await route.fulfill({ json: { service: 'michi-backend', status: 'healthy' } }); return true;
    }
    if (path === '/chats/background/subscribe') {
      await route.fulfill({ contentType: 'text/event-stream', body: ': keepalive\n\n' }); return true;
    }
    if (path === '/agent/status') {
      await route.fulfill({ json: { runtime: 'mock', label: 'Mock', hasRequiredKey: true, capabilities: {},
        availableRuntimes: [{ id: 'mock', label: 'Mock', available: true }] } }); return true;
    }
    await route.fulfill({ json: { ok: true } }); return true;
  } });
  await page.goto('/');
  const row = (id: string) => page.locator(`.terminal-sidebar [data-sidebar-row="remote:first-screen:${id}"]`);
  await expect(row('a')).toBeVisible();
  await row('a').click();
  await expect(page.getByText('Remote conversation is ready', { exact: true })).toBeVisible();
  expect(reads[0].searchParams.get('firstTrees')).toBe('15');
  expect(reads[0].searchParams.get('lean')).toBe('1');
  await page.clock.fastForward(9_000);
  await expect(row('b')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Remote connection details:/ })).toHaveCount(0);
  const fullReads = () => reads.filter(url => !url.searchParams.has('firstTrees')).length;
  await expect.poll(fullReads).toBe(1);
  releaseFull();
  await expect(row('b')).toBeVisible();
  await expect(page.getByText('Remote conversation is ready', { exact: true })).toBeVisible();
  await page.clock.fastForward(2_300);
  expect(fullReads()).toBe(1);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});
