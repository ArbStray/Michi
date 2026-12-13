import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';

// The @ menu fits the rows that match while a query filters it: it stays on
// the composer and shrinks as rows leave (MentionEditor's useFilterMotion), and
// a picked chip grows out of the typed query (mentionEnter.ts) before settling
// as a plain chip.

const ARTIFACT_NAMES = ['Notarize the DMG', 'Michi 0.9 release', 'entitlements.mac.plist', 'Release notes', 'scripts/notarize.sh', 'Design notes', 'Build matrix'];

// The backend's copy: an Artifact is mentioned as its page, and only the backend names the page (page_id).
const WORKSPACE = {
  workspace: { id: 'ws', name: 'michi', cwd: '/work/michi', active_tree_id: 'tree', created_at: 1 },
  trees: [{ id: 'tree', workspace_id: 'ws', root_node_id: 'root', name: 'Sign the CI build', created_at: 1, last_active_at: 1 }],
  nodes: [{ id: 'root', workspace_id: 'ws', tree_id: 'tree', kind: 'chat', title: 'Sign the CI build', status: 'idle', created_at: 1 }],
  edges: [],
  messages: [{ id: 'm1', node_id: 'root', role: 'user', seq: 1, content: 'Why does notarization still fail?' }],
  contexts: ARTIFACT_NAMES.map((name, i) => ({
    id: `a${i}`, workspace_id: 'ws', name, file_path: `${i}.md`, type: 'doc', kind: 'embedded', source: 'user', created_at: 1, updated_at: 1, page_id: `pg-ctx-a${i}`,
  })),
};

async function boot(page: Page) {
  await installMockApi(page, { workspaces: [WORKSPACE], custom: async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/api/, '');
    if (path === '/prefs' && route.request().method() === 'GET') {
      await route.fulfill({ json: { prefs: { onboardingCompletedAt: 1, terminalPalette: 'bone' } } });
      return true;
    }
    return false;
  } });
  await page.addInitScript(() => {
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:state', JSON.stringify({
      version: 6, activeProjectId: 'ws',
      nodes: { root: { nodeId: 'root', kind: 'chat', chatId: null, projectId: 'ws', title: 'Sign the CI build', status: 'idle', followUps: [],
        messages: [{ id: 'm1', role: 'user', text: 'Why does notarization still fail?', toolCalls: [], createdAt: 1 }] } },
      projects: [{ id: 'ws', name: 'michi', chatIds: ['root'], edges: [],
        trees: [{ id: 'tree', rootNodeId: 'root', name: 'Sign the CI build', createdAt: 1, lastActiveAt: 1 }],
        activeTreeId: 'tree', createdAt: 1,
        artifacts: ['Notarize the DMG', 'Michi 0.9 release', 'entitlements.mac.plist', 'Release notes', 'scripts/notarize.sh', 'Design notes', 'Build matrix']
          .map((name, i) => ({ id: `a${i}`, name, filePath: `${i}.md`, type: 'doc', source: 'user', createdAt: 1, updatedAt: 1 })),
      }],
    }));
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ terminalPalette: 'bone', sidebarView: 'structure', sidebarCollapsed: false,
      onboardingCompletedAt: 1, sidebarExpanded: { workspaces: { ws: true }, threads: { tree: true }, branches: {} } }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'ws::tree': ['root'] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'ws::tree': 'root' }));
  });
  await page.goto('/');
  await expect(page.locator(COMPOSER_EDITOR).first()).toBeVisible();
}

test('the mention menu shrinks to its matches while filtering; the picked chip grows in, then settles', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 760 });
  await boot(page);
  const editor = page.locator(COMPOSER_EDITOR).first();
  await editor.click();
  await page.keyboard.type('Compare this with @');
  const menu = page.getByRole('listbox', { name: 'Mentions', exact: true });
  await expect(menu).toBeVisible();
  const options = menu.getByRole('option');
  const edges = async () => {
    const box = (await menu.boundingBox())!;
    return [Math.round(box.y), Math.round(box.y + box.height)];
  };
  const opened = await edges();
  // The edge on the composer stays; the far one comes in when rows leave.
  const below = opened[0] >= (await editor.boundingBox())!.y;
  const [stays, moves] = below ? [0, 1] : [1, 0];
  const counts = [await options.count()];
  let last = opened;
  for (const key of 'not') {
    await page.keyboard.type(key);
    await expect.poll(() => options.count()).toBeLessThanOrEqual(counts[counts.length - 1]);
    const count = await options.count();
    const now = await edges();
    expect(now[stays]).toBe(opened[stays]);
    if (count < counts[counts.length - 1]) expect(now[1] - now[0]).toBeLessThan(last[1] - last[0]);
    else expect(now[moves]).toBe(last[moves]);
    counts.push(count);
    last = now;
  }
  expect(counts[counts.length - 1]).toBeLessThan(counts[0]);
  // No room is left under the last match.
  const lastRow = (await options.last().boundingBox())!;
  expect(last[1] - (lastRow.y + lastRow.height)).toBeLessThan(lastRow.height / 2);

  await page.keyboard.press('Enter');
  const chip = editor.locator('.mention-chip');
  await expect(chip).toHaveText('@Notarize the DMG');
  await expect(menu).toHaveCount(0);
  await expect(chip).not.toHaveClass(/mention-chip--enter/);
  await expect(chip).not.toHaveAttribute('data-from');
});
