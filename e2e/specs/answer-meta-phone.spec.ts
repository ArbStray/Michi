import { expect, test, type Page } from '@playwright/test';
import type { SubagentInfo } from '../../shared/src/subagents';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';

// A phone's meta line under an answer never cuts a part to "3…": a part that
// does not fit whole is dropped with the parts after it, the number of tokens
// stands without its word (which a screen reader still reads), and the
// Subagents line keeps no room for the Details it leaves out there.

const NODE = 'meta-node';
const done: SubagentInfo = {
  sessionId: 'agent-1', parentToolCallId: 'agent-1', sessionName: 'Review the diff', agentName: 'Explore',
  initialQuery: 'Review the diff', description: 'Review the diff', status: 'terminated', outcome: 'completed', result: 'Two findings.',
  background: true, group: '', dependsOn: [], prompt: 'Review the diff.', source: 'claude', startedAt: Date.now() - 10 * 60_000,
};
const running: SubagentInfo = { ...done, outcome: undefined, result: undefined };
const throttled = (n: number) => JSON.stringify({ autoContinue: { n, of: 5, reason: 'throttled', fromTurnId: 'turn-1' } });

async function boot(page: Page, width: number, usage: Record<string, unknown>, agent: SubagentInfo = done) {
  const prefs = { onboardingCompletedAt: 1, enableFollowUps: true, sidebarCollapsed: width < 700 };
  const createdAt = Date.now() - 60_000;
  const workspace = {
    workspace: { id: 'meta-ws', name: 'Meta', active_tree_id: 'meta-tree', created_at: 1 },
    trees: [{ id: 'meta-tree', workspace_id: 'meta-ws', root_node_id: NODE, name: 'Meta line', created_at: 1, last_active_at: 1 }],
    nodes: [{
      id: NODE, kind: 'chat', acp_session_id: NODE, runtime_id: 'claude', workspace_id: 'meta-ws', tree_id: 'meta-tree',
      title: 'Meta line', status: 'idle', created_at: 1,
      follow_ups: JSON.stringify(['How do the reviews disagree?']), follow_ups_source_message_id: 'answer',
    }],
    edges: [], contexts: [],
    messages: [
      { id: 'ask', node_id: NODE, role: 'user', seq: 0, content: 'Review it.', created_at: createdAt },
      // Two throttled tries Michi carried on: the meta line counts "2 retries".
      { id: 'try-1', node_id: NODE, role: 'assistant', seq: 1, content: '', created_at: createdAt },
      { id: 'go-1', node_id: NODE, role: 'user', seq: 2, content: '[auto-continue 1/5]', created_at: createdAt, metadata: throttled(1) },
      { id: 'try-2', node_id: NODE, role: 'assistant', seq: 3, content: '', created_at: createdAt },
      { id: 'go-2', node_id: NODE, role: 'user', seq: 4, content: '[auto-continue 2/5]', created_at: createdAt, metadata: throttled(2) },
      {
        id: 'answer', node_id: NODE, role: 'assistant', seq: 5, content: 'The review found two things worth a look.', created_at: createdAt,
        metadata: JSON.stringify({ subagents: [agent], usageSummary: { source: 'native', turnDurationMs: 42_000, ...usage } }),
      },
    ],
  };
  await installMockApi(page, { workspaces: [workspace], custom: async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/api/, '');
    if (path === '/prefs' && route.request().method() === 'GET') {
      await route.fulfill({ json: { prefs } });
      return true;
    }
    return false;
  } });
  await page.addInitScript((prefs) => {
    localStorage.clear();
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:prefs', JSON.stringify(prefs));
  }, prefs);
  await page.setViewportSize({ width, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await openThreadFromSidebar(page, 'Meta line');
  const message = page.locator('[data-msg-id="answer"]');
  await expect(message.locator('.t-answer-meta__text')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return message;
}

/** Each part of the meta text: shown whole on its one line, or not at all. */
function measureParts(message: ReturnType<Page['locator']>) {
  return message.locator('.t-answer-meta__text').evaluate((text) => {
    const box = text.getBoundingClientRect();
    return {
      text: text.textContent,
      parts: [...text.querySelectorAll(':scope > .t-answer-meta__part')].map((part) => {
        const r = part.getBoundingClientRect();
        const shown = r.top < box.bottom - 1;
        return { text: part.textContent, shown, whole: !shown || (r.left >= box.left - 0.5 && r.right <= box.right + 0.5), cut: part.scrollWidth > part.clientWidth + 0.5 };
      }),
      unit: (() => { const unit = text.querySelector('.t-answer-meta__unit'); return unit ? unit.getBoundingClientRect().width : null; })(),
    };
  });
}

for (const width of [390, 360]) {
  for (const [name, usage] of [
    ['tokens', { totalTokens: 1_234_567 }],
    ['cost', { charge: { amount: 0.012345, unit: 'USD', provenance: 'sdk_estimate' } }],
  ] as const) {
    test(`a ${width}px phone shows each meta part whole or not at all (${name})`, async ({ page }) => {
      const message = await boot(page, width, usage);
      const m = await measureParts(message);
      console.log(width, name, JSON.stringify(m));
      // The time, the usage, "2 retries" and "◇ 1" (its button's hidden hint is in the text too).
      expect(m.parts.map((part) => part.text)).toEqual([expect.any(String), expect.any(String), '2 retries', expect.stringMatching(/^1/)]);
      for (const part of m.parts) {
        expect(part.whole, JSON.stringify(part)).toBe(true);
        expect(part.cut, JSON.stringify(part)).toBe(false);
      }
      // Once a part is dropped, so is every part after it: the line never skips one.
      const firstDropped = m.parts.findIndex((part) => !part.shown);
      if (firstDropped >= 0) expect(m.parts.slice(firstDropped).every((part) => !part.shown)).toBe(true);
      expect(m.parts[0].shown).toBe(true);
      if (name === 'tokens') {
        expect(m.text).toContain('1.2M tokens');
        expect(m.unit).toBeLessThanOrEqual(1);
      }
    });
  }

  test(`the Subagents line on a ${width}px phone holds no room for its Details`, async ({ page }) => {
    const message = await boot(page, width, { totalTokens: 1_200 }, running);
    const meta = message.locator('.agent-line-run--roster .agent-line__meta');
    await expect(meta).toBeEmpty();
    expect((await meta.boundingBox())?.width ?? 0).toBeLessThanOrEqual(0.5);
  });
}

test('a desktop meta line keeps the word tokens', async ({ page }) => {
  const message = await boot(page, 1440, { totalTokens: 1_234_567 });
  await expect(message.getByTestId('turn-usage')).toHaveText('1.2M tokens');
  expect((await message.locator('.t-answer-meta__unit').boundingBox())?.width ?? 0).toBeGreaterThan(20);
});
