import { test, expect } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openArea, openThreadFromSidebar } from '../fixtures/shell';
import { liveWorkspace, liveAssistant } from '../fixtures/spacesLiveUpdatesFixtures';

for (const width of [1440, 390]) {
  test(`handoff receipt opens in the timeline without overflow at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(() => {
      localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1 }));
      localStorage.setItem('michi:migrated', '1');
    });
    const workspaceId = liveWorkspace.workspace.id;
    const receipt = { fromRuntime: 'claude', toRuntime: 'codex', totalMessages: 42, carriedMessages: 30,
      headMessages: 12, tailMessages: 18, cutMessages: 12, wasCut: true, charsCut: 5000,
      readNodeOffset: 13, charsIncluded: 72000, tokensIncluded: 18000, budget: 112000, budgetTokens: 28000 };
    await installMockApi(page, { workspaces: [{ ...liveWorkspace,
      workspace: { ...liveWorkspace.workspace, active_tree_id: 'handoff-tree' },
      trees: [{ id: 'handoff-tree', workspace_id: workspaceId, root_node_id: 'handoff-chat', name: 'Handoff', created_at: 1, last_active_at: 1 }],
      nodes: [{ id: 'handoff-chat', kind: 'chat', acp_session_id: 'handoff-chat', runtime_id: 'codex', workspace_id: workspaceId,
        tree_id: 'handoff-tree', title: 'Handoff', status: 'idle', created_at: 1 }],
      messages: [
        { id: 'old-answer', node_id: 'handoff-chat', role: 'assistant', seq: 0, created_at: 1, content: 'Earlier context remains visible.' },
        { id: 'handoff-user', node_id: 'handoff-chat', role: 'user', seq: 1, created_at: 2, content: 'Continue here.', metadata: JSON.stringify({ handoffReceipt: receipt }) },
      ],
    }, liveAssistant] });
    await page.goto('/');
    await expect(page.locator('.home-page')).toBeVisible();
    await openArea(page, 'conversations');
    await openThreadFromSidebar(page, 'Handoff');
    const line = page.locator('.t-handoff-receipt');
    await expect(line).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const toggle = line.getByRole('button');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    // The caption, rather than only the trailing chevron, is the hit target.
    const caption = line.getByText('Handed over', { exact: true });
    await caption.scrollIntoViewIfNeeded();
    const box = await caption.boundingBox();
    if (!box) throw new Error('receipt caption has no layout');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(line.getByText('Omitted messages: read_node from 13')).toBeVisible();
    await expect(page.getByText('Earlier context remains visible.')).toBeVisible();
    await expect.poll(() => line.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await toggle.focus();
    await page.keyboard.press('Space');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });
}
