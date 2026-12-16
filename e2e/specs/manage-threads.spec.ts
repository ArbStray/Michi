import { expect, test } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { installControlledChatStream, controlledStreamState, pushChatStream } from '../fixtures/controlledChatStream';
import { COMPOSER_EDITOR, openSettings } from '../fixtures/shell';

// Browser-only E2E: the mock delivers the tool's queue/approval protocol.
// Backend tests exercise the tool producing it; the real window executes its menu actions here.
test('an agent renames a thread and moves it to Trash only after approval', async ({ page }) => {
  const now = Date.now();
  const workspaces = [{
    workspace: { id: 'w', name: 'Thread tools', active_tree_id: 'current', created_at: now },
    trees: [
      { id: 'current', root_node_id: 'caller', created_at: now, last_active_at: now },
      { id: 'target', root_node_id: 'target-root', created_at: now, last_active_at: now - 1 },
    ],
    nodes: [
      { id: 'caller', tree_id: 'current', kind: 'chat', title: 'Request changes', created_at: now },
      { id: 'target-root', tree_id: 'target', kind: 'chat', title: 'Old research', created_at: now },
    ],
    edges: [], contexts: [], messages: [],
  }];
  const queue: Record<string, unknown>[] = [];
  const acks: Array<{ id: string; status: string }> = [];
  let approved = false;
  await installMockApi(page, { workspaces, custom: async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/ui-commands/claim')) {
      await route.fulfill({ json: { request: queue.shift() ?? null } }); return true;
    }
    if (path.includes('/ui-commands/') && path.endsWith('/ack')) {
      acks.push({ id: path.split('/').at(-2)!, ...route.request().postDataJSON() });
      await route.fulfill({ json: { accepted: true } }); return true;
    }
    if (path.endsWith('/user-input-response')) {
      const body = route.request().postDataJSON();
      if (JSON.stringify(body).includes('"answer":"Move to Trash"')) {
        approved = true;
        queue.push({ kind: 'manage_threads', id: 'trash', target: 'thread', operation: 'trash',
          treeId: 'target', rootNodeId: 'target-root', callerNodeId: 'caller',
          expectedTitle: 'Research notes', expiresAt: Date.now() + 30_000 });
      }
      await route.fulfill({ json: { ok: true } }); return true;
    }
    return false;
  } });
  await installControlledChatStream(page);
  await page.addInitScript(() => localStorage.setItem('michi:migrated', '1'));
  await page.goto('/');
  await page.getByText('Request changes', { exact: true }).first().click();
  await page.locator(COMPOSER_EDITOR).first().fill('Rename the research thread and move it to Trash.');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect.poll(async () => (await controlledStreamState(page)).requests.length).toBe(1);
  queue.push({ kind: 'manage_threads', id: 'rename', target: 'thread', operation: 'rename',
    treeId: 'target', rootNodeId: 'target-root', callerNodeId: 'caller',
    name: 'Research notes', expiresAt: Date.now() + 30_000 });
  await expect.poll(() => acks.find(ack => ack.id === 'rename')?.status).toBe('applied');
  await expect(page.getByText('Research notes', { exact: true }).first()).toBeVisible();
  await pushChatStream(page, [{
    event: 'user_input_request',
    data: { requestId: 1, interactionId: 'approval:trash:1', questions: [{
      id: 'q', header: 'Threads', question: 'Move “Research notes” to Trash?',
      options: [{ label: 'Move to Trash' }, { label: 'Cancel' }], multiSelect: false,
      approval: { approve: 'Move to Trash', decline: 'Cancel', verb: 'Move to Trash', subject: 'Research notes', danger: true },
    }] },
  }]);
  const card = page.locator('.ask-card.ask-approval');
  await expect(card).toBeVisible();
  expect(approved).toBe(false);
  expect(acks.some(ack => ack.id === 'trash')).toBe(false);
  await card.getByRole('button', { name: 'Move to Trash', exact: true }).click();
  await expect.poll(() => acks.find(ack => ack.id === 'trash')?.status).toBe('applied');
  await expect(page.getByText('Moved “Research notes” to Trash', { exact: true })).toBeVisible();
  await pushChatStream(page, [{ event: 'done', data: { stopReason: 'end_turn' } }], true);
  const settings = await openSettings(page, 'Trash');
  await expect(settings.locator('.settings-history__row').filter({ hasText: 'Research notes' })).toBeVisible();
});
