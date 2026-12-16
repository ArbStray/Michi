import { expect, test, type Page } from '@playwright/test';
import type { SubagentInfo } from '../../shared/src/subagents';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';

// The answer's footer reads as one column: the meta line, the Subagents count
// line and the Explore further rows share one icon centre and one text start
// on the left, and one edge on the right (the composer's send button). Before
// the fix the icon centres were 7/8/13px, the text 24/28px and the right edges
// 11/2/21/9px in from the row (dev a6db017b2).

// Failed: a roster that is all Done has no line of its own (owner 2026-12-15).
const subagent: SubagentInfo = {
  sessionId: 'agent-1', parentToolCallId: 'agent-1', sessionName: 'Review the diff', agentName: 'Explore',
  initialQuery: 'Review the diff', description: 'Review the diff', status: 'terminated', outcome: 'failed', error: 'Tool crashed', background: true,
  group: '', dependsOn: [], prompt: 'Review the diff.', source: 'claude', startedAt: Date.now() - 10 * 60_000,
};
const done: SubagentInfo = { ...subagent, outcome: 'completed', error: undefined, result: 'Two findings.' };

async function boot(page: Page, density: 'compact' | 'airy', agent: SubagentInfo = subagent) {
  const prefs = { onboardingCompletedAt: 1, enableFollowUps: true, sidebarCollapsed: true, defaultPaneWidth: 1100,
    paneWidthMode: 'fixed', messageFontSize: 16, sidebarDensity: density };
  const workspace = {
    workspace: { id: 'align-ws', name: 'Alignment', active_tree_id: 'tree', created_at: 1 },
    trees: [{ id: 'tree', workspace_id: 'align-ws', root_node_id: 'root', name: 'Footer', created_at: 1, last_active_at: 1 }],
    nodes: [{
      id: 'root', kind: 'chat', acp_session_id: 'root', runtime_id: 'claude', workspace_id: 'align-ws', tree_id: 'tree',
      title: 'Footer', status: 'idle', created_at: 1,
      follow_ups: JSON.stringify(['How do the reviews disagree?', 'Can the review add a side-by-side?']),
      follow_ups_source_message_id: 'answer',
    }],
    edges: [], contexts: [],
    messages: [
      { id: 'ask', node_id: 'root', role: 'user', seq: 0, content: 'Review it.', created_at: 2 },
      {
        id: 'answer', node_id: 'root', role: 'assistant', seq: 1, content: 'Started the review.', created_at: 3,
        metadata: JSON.stringify({ subagents: [agent] }),
      },
    ],
  };
  await installMockApi(page, { workspaces: [workspace], custom: async route => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/api/, '');
    if (path === '/prefs' && route.request().method() === 'GET') {
      await route.fulfill({ json: { prefs } });
      return true;
    }
    return false;
  } });
  await page.addInitScript(prefs => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:prefs', JSON.stringify(prefs));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'align-ws::tree': ['root'] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'align-ws::tree': 'root' }));
  }, prefs);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await openThreadFromSidebar(page, 'Footer');
  const pane = page.locator('.terminal-pane[data-node-id="root"]');
  await expect(pane.locator('.t-followup-row')).toHaveCount(2);
  if (agent === subagent) await expect(pane.locator('.agent-line-run--roster')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return pane;
}

// Settings › Density: compact gives the dense transcript, airy the comfortable one, where run lines hang their icon.
for (const density of ['compact', 'airy'] as const) {
  test(`footer icons, text and right edges line up (${density})`, async ({ page }) => {
    const pane = await boot(page, density);
    const m = await pane.evaluate((root) => {
      // Glyph ink, not the svg box: icons carry different amounts of padding.
      const ink = (sel: string) => {
        const host = root.querySelector(sel);
        const svg = host instanceof SVGSVGElement ? host : host?.querySelector('svg');
        if (!svg) return null;
        const b = svg.getBBox(), m = svg.getScreenCTM()!;
        // All four corners: some glyphs are rotated (BranchIcon is Split turned 90°).
        const xs = [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]]
          .map(([x, y]) => new DOMPoint(x, y).matrixTransform(m).x);
        const left = Math.min(...xs), right = Math.max(...xs);
        return { left, right, cx: (left + right) / 2 };
      };
      const r = (sel: string) => root.querySelector(sel)?.getBoundingClientRect() ?? null;
      const textStart = (sel: string) => {
        const el = root.querySelector(sel) as HTMLElement | null;
        if (!el) return NaN;
        return el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft);
      };
      const row = r('.t-followup-row');
      const edge = row ? row.left : NaN;
      const right = row ? row.right : NaN;
      return {
        icon: {
          copy: (ink('.t-answer-meta [data-message-action="copy"]')?.cx ?? NaN) - edge,
          roster: (ink('.agent-line-run--roster .agent-line__ico')?.cx ?? NaN) - edge,
          lead: (ink('.t-followup-row .t-followup-lead')?.cx ?? NaN) - edge,
        },
        text: {
          roster: textStart('.agent-line-run--roster .agent-line__txt') - edge,
          follow: textStart('.t-followup-row .t-followup-text') - edge,
        },
        right: {
          toggle: right - (ink('.t-followups-meta-toggle')?.right ?? NaN),
          details: right - (ink('.agent-line-run--roster .agent-line > svg:last-of-type')?.right ?? NaN),
          branch: right - (ink('.t-followup-row .t-followup-branch-glyph')?.right ?? NaN),
          // The send button is a filled square: its fill is the edge.
          send: right - ([...root.querySelectorAll('.terminal-composer button')].pop()?.getBoundingClientRect().right ?? NaN),
        },
      };
    });
    console.log(density, JSON.stringify(m));
    const spread = (o: Record<string, number>) => Math.max(...Object.values(o)) - Math.min(...Object.values(o));
    expect(spread(m.icon), JSON.stringify(m.icon)).toBeLessThanOrEqual(1.5);
    expect(spread(m.text), JSON.stringify(m.text)).toBeLessThanOrEqual(1);
    expect(spread(m.right), JSON.stringify(m.right)).toBeLessThanOrEqual(2);
  });
}

// Owner 2026-12-15 (mocks/subagents-done-recede, B): all Done, the meta line counts them.
test('a roster that is all Done is a part of the meta line, its diamond on the text', async ({ page }) => {
  const pane = await boot(page, 'airy', done);
  await expect(pane.locator('.agent-line-run--roster')).toHaveCount(0);
  const count = pane.locator('.t-answer-meta [data-testid="message-subagents-meta"]');
  await expect(count).toHaveText('1 agent');
  const m = await count.evaluate((button) => {
    const svg = button.querySelector('svg')!.getBoundingClientRect();
    const text = button.querySelector('span')!.getBoundingClientRect();
    const time = button.closest('.t-answer-meta__text')!.querySelector('.t-answer-meta__part')!.getBoundingClientRect();
    return { diamond: svg.top + svg.height / 2, text: text.top + text.height / 2, time: time.top + time.height / 2 };
  });
  expect(Math.abs(m.diamond - m.text), JSON.stringify(m)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(m.text - m.time), JSON.stringify(m)).toBeLessThanOrEqual(1);
  await count.click();
  await expect(page.getByRole('dialog', { name: 'Background work' })).toBeVisible();
});
