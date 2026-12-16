import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';

const answer = [
  'Keep tool output separate from **runtime control messages**. Check the tool definition, stream events, and rendered output.',
  '',
  '- Stream events',
  '- Rendered output',
  '',
  'A second paragraph stays plain.',
].join('\n');

async function boot(page: Page, palette: string) {
  const prefs = { terminalPalette: palette, onboardingCompletedAt: 1, sidebarCollapsed: true,
    defaultPaneWidth: 880, paneWidthMode: 'fixed' };
  const createdAt = Date.now() - 5 * 60_000;
  const node = (id: string, title: string, status = 'idle') => ({
    id, kind: 'chat', acp_session_id: id, runtime_id: 'mock', workspace_id: 'quote-ws', tree_id: 'tree',
    title, status, created_at: createdAt, follow_ups: '[]',
  });
  const edge = (target: string, at: number) => ({
    source_node_id: 'root', target_node_id: target, kind: 'branch', anchor_message_id: 'root-answer', created_at: createdAt + at,
  });
  const workspace = {
    workspace: { id: 'quote-ws', name: 'Quote branches', active_tree_id: 'tree', created_at: createdAt },
    trees: [{ id: 'tree', workspace_id: 'quote-ws', root_node_id: 'root', name: 'Tool output', created_at: createdAt, last_active_at: createdAt }],
    nodes: [node('root', 'Tool output'), node('child', 'Control messages in the stream'), node('other', 'Where usage events come from', 'error')],
    edges: [edge('child', 3), edge('other', 6)],
    messages: [
      { id: 'root-question', node_id: 'root', role: 'user', seq: 0, content: 'Review the tool result handling.', created_at: createdAt },
      { id: 'root-answer', node_id: 'root', role: 'assistant', seq: 1, content: answer, created_at: createdAt + 1 },
      // Branch on a selection: the selection crossed the bold text.
      { id: 'child-question', node_id: 'child', role: 'user', seq: 0, content: 'Which ones?', created_at: createdAt + 4,
        metadata: JSON.stringify({ quotedText: 'from runtime control messages. Check' }) },
      { id: 'child-answer', node_id: 'child', role: 'assistant', seq: 1, created_at: createdAt + 5,
        content: '**Mode changes** and usage. Both ride the session channel, so they never mix with tool output or the rendered reply.' },
      // A second branch on a passage inside the first: one mark lists both.
      { id: 'other-question', node_id: 'other', role: 'user', seq: 0, content: 'And usage?', created_at: createdAt + 7,
        metadata: JSON.stringify({ quotedText: 'runtime control messages' }) },
    ],
    contexts: [],
  };
  await installMockApi(page, { workspaces: [workspace], custom: async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/api/, '');
    if (path === '/prefs' && route.request().method() === 'GET') {
      await route.fulfill({ json: { prefs } });
      return true;
    }
    return false;
  } });
  await page.addInitScript((initial) => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:prefs', JSON.stringify(initial));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'quote-ws::tree': ['root'] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'quote-ws::tree': 'root' }));
  }, prefs);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await openThreadFromSidebar(page, 'Tool output');
  return page.locator('.terminal-pane[data-node-id="root"]');
}

for (const palette of ['monokai', 'bone']) {
  test(`a quoted passage is underlined and its card opens the branch: ${palette}`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const pane = await boot(page, palette);
    const underline = pane.locator('[data-msg-id="root-answer"] .t-branch-anchor-underline');
    await expect(underline).toHaveCount(1);
    await expect(underline).toHaveText('from runtime control messages. Check');
    await expect(underline.locator('strong')).toHaveText('runtime control messages');
    await expect(underline).toHaveCSS('text-decoration-line', 'underline');
    await expect(underline).toHaveCSS('text-decoration-style', 'dotted');
    // The branches keep their turn markers below the reply.
    await expect(pane.getByRole('button', { name: 'Open branch: Control messages in the stream' })).toBeVisible();

    await underline.hover();
    const card = page.getByRole('group', { name: '2 branches from this passage' });
    await expect(card).toBeVisible();
    // The card sits below the passage's whole block, covering none of it:
    // the paragraph and the list it leads into.
    const list = pane.locator('[data-msg-id="root-answer"] ul');
    const [blockBox, box] = await Promise.all([list.boundingBox(), card.boundingBox()]);
    expect(box!.y).toBeGreaterThanOrEqual(blockBox!.y + blockBox!.height);
    expect(box!.y - (blockBox!.y + blockBox!.height)).toBeLessThan(12);
    const items = card.locator('.t-branch-card-item');
    await expect(items).toHaveCount(2);
    // Each branch reads as a footnote: the question asked in it, then its reply.
    await expect(items.first().locator('.t-branch-card-question')).toHaveText('Which ones?');
    await expect(items.first().locator('.t-branch-card-reply')).toHaveText(/^Mode changes and usage\. Both ride/);
    await expect(items.nth(1).locator('.t-branch-card-question')).toHaveText('And usage?');
    await expect(items.nth(1).locator('.t-branch-anchor-status')).toHaveText('Needs attention');
    // Nothing in the card overflows its row.
    const overflow = await card.evaluate((root) => Array.from(root.querySelectorAll<HTMLElement>('.t-branch-card-item, .t-branch-card-head'))
      .filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className));
    expect(overflow).toEqual([]);
    await items.first().hover();
    await page.screenshot({ path: info.outputPath('quote-card.png'), clip: { x: box!.x - 220, y: box!.y - 70, width: 780, height: box!.height + 100 } });

    // The pointer can travel into the card, and a row opens its branch.
    await card.getByRole('button', { name: 'Open branch: Control messages in the stream' }).click();
    await expect(page.locator('.terminal-pane[data-node-id="child"]')).toBeVisible();
    await expect(card).toHaveCount(0);
  });
}

test('the branch’s quote goes back to the passage in its parent', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const root = await boot(page, 'monokai');
  await root.getByRole('button', { name: 'Open branch: Control messages in the stream' }).click();
  const child = page.locator('.terminal-pane[data-node-id="child"]');
  const row = child.locator('[data-msg-id="child-question"] .t-ctx.is-quote');
  await expect(row).toBeVisible();
  const back = row.getByRole('button', { name: 'Go to the passage in Tool output' });

  // Hovering the quote shows where it is: the passage among the reply's words.
  await row.locator('.t-ctx-excerpt').hover();
  const card = page.getByRole('group', { name: 'Quoted from Tool output' });
  await expect(card).toBeVisible();
  await expect(back).toHaveCSS('opacity', '1');
  await expect(card.locator('.t-quote-origin-passage')).toHaveText('from runtime control messages. Check');
  await expect(card).toContainText('Keep tool output separate from runtime control messages. Check the tool definition');
  const [rowBox, cardBox] = await Promise.all([row.boundingBox(), card.boundingBox()]);
  await page.screenshot({ path: info.outputPath('quote-origin-card.png'), clip: { x: cardBox!.x - 40, y: rowBox!.y - 60, width: 520, height: cardBox!.y + cardBox!.height - rowBox!.y + 90 } });

  // The card goes there: the parent's pane, scrolled to its passage. The jump
  // is the scroll: the passage keeps its underline and nothing flashes on it.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await card.getByRole('button', { name: 'Go to the passage in Tool output' }).click();
  await expect(card).toHaveCount(0);
  const underline = root.locator('[data-msg-id="root-answer"] .t-branch-anchor-underline');
  await expect(underline).toBeInViewport();
  await expect(underline).toHaveClass('t-branch-anchor-underline');
  await expect(underline).toHaveCSS('animation-name', 'none');
  const mark = (await underline.boundingBox())!;
  await page.screenshot({ path: info.outputPath('quote-origin-landed.png'), clip: { x: mark.x - 220, y: mark.y - 40, width: 900, height: 110 } });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the quote’s ↰ shows without hover and a tap goes back to the passage', async ({ page }, info) => {
    const root = await boot(page, 'monokai');
    await root.getByRole('button', { name: 'Open branch: Control messages in the stream' }).tap();
    const child = page.locator('.terminal-pane[data-node-id="child"]');
    const back = child.getByRole('button', { name: 'Go to the passage in Tool output' });
    await expect(back).toBeVisible();
    await expect(back).toHaveCSS('opacity', '1');
    await page.screenshot({ path: info.outputPath('quote-origin-phone-branch.png') });
    await back.tap();
    // No card on touch: the tap goes straight there.
    await expect(page.getByRole('group', { name: 'Quoted from Tool output' })).toHaveCount(0);
    const underline = page.locator('.terminal-pane[data-node-id="root"] [data-msg-id="root-answer"] .t-branch-anchor-underline');
    await expect(underline).toBeInViewport();
    await expect(underline).toHaveClass('t-branch-anchor-underline');
    await page.screenshot({ path: info.outputPath('quote-origin-phone-landed.png') });
  });
});
