import { expect, test } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { composerModels, runtimeCapabilities } from '../fixtures/composerModels';

test('node sync shows an agent selection, a user pick replaces it, and reload preserves it', async ({ page }) => {
  const node = { id: 'chat', workspace_id: 'ws', tree_id: 'tree', title: 'Model selection',
    kind: 'chat', status: 'idle', runtime_id: 'codex', model_id: 'gpt-5.4', reasoning: 'medium',
    acp_session_id: 'native-chat', pending_model_change: null as string | null, created_at: 1 };
  const workspace = { workspace: { id: 'ws', name: 'Models', cwd: '/tmp', active_tree_id: 'tree', created_at: 1 },
    trees: [{ id: 'tree', workspace_id: 'ws', root_node_id: 'chat', created_at: 1, last_active_at: 1 }],
    nodes: [node], edges: [], messages: [], contexts: [] };
  let changed!: () => void;
  const change = new Promise<void>(resolve => { changed = resolve; });
  const picks: Array<{ modelId?: string; reasoning?: string; defer?: boolean }> = [];
  await installMockApi(page, {
    workspaces: [workspace],
    backgroundFeed: async connection => {
      if (connection === 1) {
        await change;
        return `event: workspace_structure_changed\ndata: ${JSON.stringify({ epoch: 'models', seq: 1,
          changes: [{ entity: 'node', op: 'updated', workspaceId: 'ws', treeId: 'tree', nodeId: 'chat' }] })}\n\n`;
      }
      return ': keepalive\n\n';
    },
    custom: async route => {
      const url = new URL(route.request().url());
      const path = url.pathname.replace(/^.*\/api/, '');
      let json: unknown;
      if (path === '/persistence/capabilities') json = { protocolVersion: 2, authoritativeTurnPersistence: true,
        durableNodePrerequisite: true, explicitCommands: true, backgroundWorkspaceSync: true, legacySyncAccepted: true };
      else if (path === '/agent/status') json = { runtime: 'codex', label: 'Codex', model: 'gpt-5.4', reasoning: 'medium',
        hasRequiredKey: true, capabilities: runtimeCapabilities('codex'), availableRuntimes: [{ id: 'codex', label: 'Codex', available: true }] };
      else if (path === '/workspaces/ws') json = workspace;
      else if (path === '/chats/chat/set-model') {
        const pick = route.request().postDataJSON();
        picks.push(pick);
        node.pending_model_change = JSON.stringify({ runtimeId: 'codex', modelId: pick.modelId,
          reasoning: 'high', source: 'user' });
        json = { ok: true };
      } else return false;
      await route.fulfill({ json });
      return true;
    },
  });
  for (const endpoint of ['models', 'runtime-catalog']) {
    await page.route(`**/api/agent/${endpoint}*`, async route => route.fulfill({ json: {
      models: composerModels.codex, providers: [], capabilities: runtimeCapabilities('codex'), sanitizedModel: null } }));
  }
  await page.goto('/');
  await page.getByTestId('workspace-row-ws').getByText('Model selection', { exact: true }).click();
  const trigger = page.getByRole('button', { name: /^Model settings:/ }).first();
  await expect(trigger).toContainText(/gpt-5\.4/i);
  node.pending_model_change = JSON.stringify({ runtimeId: 'codex', modelId: 'gpt-5.3-codex', reasoning: 'high', source: 'agent' });
  changed();
  await expect(trigger).toContainText(/gpt-5\.3[- ]codex/i);
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-label', /High effort/);
  await page.getByRole('button', { name: /Select model:/ }).click();
  await page.getByRole('menuitemradio', { name: /^GPT-5.4/ }).click();
  await expect.poll(() => picks).toEqual([{ modelId: 'gpt-5.4', defer: true }]);
  await expect(trigger).toContainText(/gpt-5\.4/i);
  await page.reload();
  await page.getByTestId('workspace-row-ws').getByText('Model selection', { exact: true }).click();
  await expect(trigger).toContainText(/gpt-5\.4/i);
  await expect(trigger).toHaveAttribute('aria-label', /High effort/);
});
