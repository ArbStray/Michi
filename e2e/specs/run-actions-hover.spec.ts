import { expect, test } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openArea, openThreadFromSidebar } from '../fixtures/shell';
import { createSpacesLiveUpdatesMock, liveAssistant, liveWorkspace } from '../fixtures/spacesLiveUpdatesFixtures';

// A run's actions sit under its last part and show while an earlier part is
// hovered. The image viewer opens inside the message in React's tree and
// outside it on the page, so closing it under the pointer is a leave the
// message hears of only from the page's own events.

const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#3a6"/></svg>';

function thread() {
  const id = liveWorkspace.workspace.id;
  const message = (seq: number, role: string, content: string, blocks?: unknown[]) => ({
    id: `m${seq}`, node_id: 'run-root', role, seq, created_at: 2 + seq, content, ...(blocks ? { blocks: JSON.stringify(blocks) } : {}),
  });
  return {
    ...liveWorkspace,
    workspace: { ...liveWorkspace.workspace, active_tree_id: 'tree-run' },
    trees: [{ id: 'tree-run', workspace_id: id, root_node_id: 'run-root', name: 'Run thread', created_at: 1, last_active_at: 1 }],
    nodes: [{ id: 'run-root', kind: 'chat', acp_session_id: 'run-root', runtime_id: 'mock', workspace_id: id, tree_id: 'tree-run', title: 'Run thread', status: 'idle', created_at: 1 }],
    messages: [
      message(0, 'user', 'Go'),
      message(1, 'assistant', 'First part.', [
        { id: 'b1', kind: 'answer', rawText: 'First part.' },
        { id: 'b2', kind: 'image', workspaceId: id, path: '.attachments/shot.svg', mimeType: 'image/svg+xml', size: PICTURE.length, width: 640, height: 400 },
      ]),
      message(2, 'assistant', 'Second part.'),
      message(3, 'user', 'Next'),
      message(4, 'assistant', 'Last answer.'),
    ],
  };
}

for (const how of ['a click beside the picture', 'Escape'] as const) {
  test(`a run's actions hide once the image viewer over it closes by ${how}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.addInitScript(() => {
      localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1 }));
      localStorage.setItem('michi:migrated', '1');
    });
    const mock = createSpacesLiveUpdatesMock();
    await installMockApi(page, {
      workspaces: [thread(), liveAssistant],
      custom: async (route, ...rest) => {
        if (!new URL(route.request().url()).pathname.endsWith('/shot.svg')) return mock.handle(route, ...rest);
        await route.fulfill({ status: 200, contentType: 'image/svg+xml', body: PICTURE });
        return true;
      },
    });
    await page.goto('/');
    await openArea(page, 'conversations');
    await openThreadFromSidebar(page, 'Run thread');
    const part = page.locator('[data-msg-id="m1"]');
    const actions = page.locator('[data-msg-id="m2"] .t-msg-actions');
    await part.getByText('First part.').hover();
    await expect(actions).toHaveCSS('opacity', '1');

    await part.locator('.t-image-frame img').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    const beside = [120, 450] as const;
    if (how === 'Escape') {
      await page.mouse.move(...beside, { steps: 4 });
      await page.keyboard.press('Escape');
    } else {
      await page.mouse.click(...beside);
    }
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.mouse.move(60, 520, { steps: 5 });
    await page.locator('[data-msg-id="m4"]').hover();
    await expect(actions).toHaveCSS('opacity', '0');
  });
}
