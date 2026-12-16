import { expect, test } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { controlledStreamState, installControlledChatStream, pushChatStream } from '../fixtures/controlledChatStream';
import { COMPOSER_EDITOR } from '../fixtures/shell';

const workspaceId = 'instructions-ws';
const treeId = 'instructions-tree';
const nodeId = 'instructions-chat';
const before = Array.from({ length: 40 }, (_, i) => i === 20
  ? '- Read and write only the copy the region’s planner reads. Never write both copies.'
  : `Keep rule ${i + 1}.`);
const after = [...before];
after[20] = '- Read and write only the copy the region’s planner reads. Never write either copy without approval.';
const question = {
  id: 'q1',
  question: `Change instructions for “Dashboard”?\nInstructions: “${before.join('\n')}” → “${after.join('\n')}”`,
  header: 'Instructions',
  multiSelect: false,
  options: [{ label: 'Save' }, { label: 'Cancel' }],
  approval: { approve: 'Save', decline: 'Cancel', verb: 'Change instructions', subject: 'Dashboard' },
};

for (const source of ['live', 'saved'] as const) {
  test.describe(`${source} instructions approval`, () => {
    const phone = source === 'saved';
    test.use({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: phone, isMobile: phone });

    test('shows the exact diff and expands context without approving', async ({ page }, testInfo) => {
      const responses: Array<Record<string, unknown>> = [];
      await installMockApi(page, {
        workspaces: [{
          workspace: { id: workspaceId, name: 'Dashboard', active_tree_id: treeId, created_at: 1 },
          trees: [{ id: treeId, workspace_id: workspaceId, root_node_id: nodeId, name: 'Instructions', created_at: 1, last_active_at: 1 }],
          nodes: [{
            id: nodeId, kind: 'chat', workspace_id: workspaceId, tree_id: treeId, acp_session_id: nodeId, runtime_id: 'mock',
            title: 'Instructions', status: phone ? 'streaming' : 'idle', created_at: 1,
            ...(phone ? { last_applied_turn_id: 'turn-1', last_applied_seq: 4 } : {}),
          }],
          edges: [],
          messages: phone ? [
            { id: 'u1', node_id: nodeId, role: 'user', content: 'Update the instructions', seq: 0, created_at: 1 },
            { id: 'a1', node_id: nodeId, role: 'assistant', content: '', seq: 1, created_at: 2,
              blocks: JSON.stringify([{ id: 'a1-b-0', kind: 'user-input', requestId: 3, section: 'answer', rawOffset: 0,
                interaction: { interactionId: 'turn-1:input:3', requestId: 3, questions: [question], answers: [], status: 'pending' } }]) },
          ] : [],
          artifacts: [],
        }],
        custom: async (route) => {
          const request = route.request();
          const path = new URL(request.url()).pathname.replace(/^.*\/api/, '');
          if (phone && /^\/chats\/[^/]+\/stream$/.test(path)) {
            await route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': keepalive\n\n' });
            return true;
          }
          if (request.method() === 'POST' && path.endsWith('/user-input-response')) {
            responses.push(request.postDataJSON());
            await route.fulfill({ json: { ok: true } });
            return true;
          }
          return false;
        },
      });
      await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({
        onboardingCompletedAt: 1, diffLayout: 'split', diffWrap: false, diffIgnoreWhitespace: true,
      })));
      if (!phone) await installControlledChatStream(page);
      await page.goto('/');
      if (phone) {
        await page.locator('.ask-notice').getByRole('button', { name: 'Open Instructions', exact: true }).tap();
      } else {
        await page.getByText('Instructions', { exact: true }).first().click();
        await page.locator(COMPOSER_EDITOR).first().fill('Update the instructions');
        await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
        await expect.poll(async () => (await controlledStreamState(page)).requests.length).toBe(1);
        await pushChatStream(page, [{ event: 'user_input_request', data: {
          requestId: 3, interactionId: 'turn-1:input:3', questions: [question],
        } }]);
      }

      const card = page.locator('.ask-card.ask-approval');
      const diff = card.locator('.diff-view');
      await expect(diff).toHaveAttribute('data-layout', 'unified');
      await expect(diff).toHaveAttribute('data-wrap', 'on');
      await expect(diff.locator('[data-kind="del"] .diff-view__code')).toHaveText(before[20]);
      await expect(diff.locator('[data-kind="add"] .diff-view__code')).toHaveText(after[20]);
      await expect(card.getByLabel('1 line added, 1 line removed')).toBeVisible();
      await expect(card.locator('.diff-view__mark')).not.toHaveCount(0);
      await expect(card.getByText('Keep rule 1.', { exact: true })).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready);
      await card.screenshot({ path: testInfo.outputPath(phone ? 'm-instructions-diff.png' : 'd-instructions-diff.png') });

      await card.getByRole('button', { name: 'Show 17 lines', exact: true }).click();
      await expect(card.getByText('Keep rule 1.', { exact: true })).toBeVisible();
      expect(responses).toHaveLength(0);
      expect(await diff.evaluate((el) => el.scrollWidth > el.clientWidth + 1)).toBe(false);
      expect(await card.evaluate((el) => el.scrollWidth > el.clientWidth + 1)).toBe(false);

      const save = card.getByRole('button', { name: 'Save', exact: true });
      await expect(save).not.toBeFocused();
      await save.click();
      await expect.poll(() => responses.length).toBe(1);
      expect(responses[0]).toMatchObject({
        requestId: 3, interactionId: 'turn-1:input:3', answers: [{ id: 'q1', question: question.question, answer: 'Save' }],
      });
    });
  });
}
