import { expectDecisionSize } from '../fixtures/decisionSize';
import fs from 'node:fs';
import { test, expect, type Page, type Route } from '@playwright/test';
import { installMockApi, bootWithWorkspace, sseBody } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';

/**
 * A reply that shows rich blocks (show_blocks): the backend's `blocks` frame
 * draws each block to answer (form, poll, choice, buttons) as a card of its
 * own and the stats in the reply's flow; answering one sends a single
 * message in the same thread, and the card turns into what was sent, after
 * a reload too. Skip stores a skip and sends nothing; a card whose reply the
 * person wrote after is answered in the chat, and one another thread wrote
 * after leaves it open. The mock API stands
 * in for the backend: block submissions (routes/blockSubmissions.ts: first
 * write wins, 409 after), and the messages a send stores.
 */

const SHOTS = process.env.MICHI_CHAT_BLOCKS_SHOTS ?? '/tmp/iblocks-c';

const FORM = { type: 'form', id: 'cb-form', title: 'Trip details', prompt: 'Plan the trip with these details', fields: [
  { key: 'city', label: 'City', type: 'text', required: true },
  { key: 'nights', label: 'Nights', type: 'number' },
] };
const POLL = { type: 'poll', id: 'cb-poll', question: 'Which day should we leave?', options: ['Friday', 'Saturday'] };
const STATS = [
  { type: 'stat', id: 'cb-stat', label: 'Budget left', value: '$420', delta: '-$80', deltaTone: 'down' },
  { type: 'stat', id: 'cb-stat-2', label: 'Booked', value: '2 / 3' },
];
const DAYS = ['5/10 周一', '5/11 周二', '5/12 周三', '5/13 周四', '5/14 周五'];
/** A form longer than a phone's pane. */
const DINNER = { type: 'form', id: 'cb-dinner', title: '餐厅条件', prompt: '按这些条件查：', fields: [
  { key: 'city', label: '城市', type: 'select', options: ['罗马', '里斯本', '首尔', '东京', '巴黎'] },
  { key: 'people', label: '人数', type: 'number', min: 1, max: 14, unit: '人', default: 2 },
  { key: 'budget', label: '人均 100 欧元包含', type: 'select', options: ['税、小费和酒', '税和小费，不喝酒', '只算菜单价'], default: '税和小费，不喝酒' },
  { key: 'dates', label: '哪几天可以', type: 'multiselect', options: DAYS, default: DAYS },
  { key: 'time', label: '用餐时间', type: 'select', options: ['午餐', '晚餐', '都可以'], default: '都可以' },
  { key: 'diet', label: '忌口', type: 'text' },
] };
/** A reply asks one thing at a time: the poll, with its figures. */
const BLOCKS = [POLL, ...STATS];
const FALLBACK = 'Trip\n\nWhich day should we leave?\n- Friday\n- Saturday\n\nBudget left: $420 (-$80)\n\nBooked: 2 / 3';

interface Sent { path: string; displayText: string; blockAnswer?: unknown }
interface Mock { sent: Sent[]; submissions: Array<{ host: string; blockId: string; signature: string; value: unknown }> }
type Workspace = { messages: Array<Record<string, unknown>>; [key: string]: unknown };

/**
 * The thread's turns (the first shows the blocks, the rest answer) and an
 * in-memory block_submissions table. With a seeded workspace, a send is
 * stored in it with its reply, as the backend stores them, so a reload reads
 * them back. `replyDelayMs` holds each reply back, as an agent takes a while.
 */
async function installBlocksBackend(page: Page, workspaces?: Workspace[], replyDelayMs = 0): Promise<Mock> {
  const mock: Mock = { sent: [], submissions: [] };
  const stored = new Map<string, { host: string; submission: Record<string, unknown> }>();
  const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await installMockApi(page, { ...(workspaces ? { workspaces } : {}), custom: async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (/\/workspaces\/[^/]+\/block-submissions$/.test(path)) {
      if (request.method() === 'GET') {
        const host = url.searchParams.get('host');
        return json(route, 200, { submissions: [...stored.values()].filter((row) => row.host === host).map((row) => row.submission) }).then(() => true);
      }
      const body = request.postDataJSON() as { host: { kind: string; nodeId: string; messageId: string }; blockId: string; signature: string; value: unknown; text: string };
      const host = `chat:${body.host.nodeId}:${body.host.messageId}`;
      const key = `${host}\0${body.blockId}\0${body.signature}`;
      const existing = stored.get(key);
      if (existing) return json(route, 409, { code: 'already_submitted', submission: existing.submission }).then(() => true);
      const submission = { blockId: body.blockId, signature: body.signature, value: body.value, text: body.text, submittedAt: Date.now() };
      stored.set(key, { host, submission });
      mock.submissions.push({ host, blockId: body.blockId, signature: body.signature, value: body.value });
      return json(route, 201, { submission }).then(() => true);
    }
    if (request.method() !== 'POST' || !/\/chats\/[^/]+\/message$/.test(path)) return false;
    const payload = request.postDataJSON() as { displayText?: string; text?: string; userMetadata?: { blockAnswer?: unknown } };
    const displayText = payload.displayText ?? payload.text ?? '';
    mock.sent.push({ path, displayText, ...(payload.userMetadata?.blockAnswer ? { blockAnswer: payload.userMetadata.blockAnswer } : {}) });
    const first = !workspaces && mock.sent.length === 1;
    const seeded = workspaces?.[0];
    if (seeded) {
      const nodeId = decodeURIComponent(path.split('/').at(-2) ?? '');
      const seq = seeded.messages.length;
      seeded.messages.push(
        { id: `u-sent-${seq}`, node_id: nodeId, role: 'user', seq, content: displayText,
          ...(payload.userMetadata?.blockAnswer ? { metadata: JSON.stringify({ blockAnswer: payload.userMetadata.blockAnswer }) } : {}) },
        { id: `a-sent-${seq}`, node_id: nodeId, role: 'assistant', seq: seq + 1, content: 'Noted, thanks.' },
      );
    }
    if (replyDelayMs) await new Promise((resolve) => setTimeout(resolve, replyDelayMs));
    await route.fulfill({ contentType: 'text/event-stream', body: sseBody(first ? [
      { event: 'turn_start', data: { turnId: 'turn-1', assistantId: 'a-blocks-1', nodeId: '', userText: displayText } },
      { event: 'chunk', data: { text: 'A few details first.' } },
      { event: 'tool_call', data: { toolCallId: 'tc-blocks', title: 'show_blocks', status: 'completed', kind: 'other', inputJson: JSON.stringify({ title: 'Trip', blocks: BLOCKS.map(({ id: _id, ...block }) => block) }) } },
      { event: 'blocks', data: { blocks: BLOCKS, title: 'Trip', fallbackText: FALLBACK } },
      { event: 'done', data: { stopReason: 'end_turn', persisted: true } },
    ] : [
      { event: 'chunk', data: { text: 'Noted, thanks.' } },
      { event: 'done', data: { stopReason: 'end_turn', persisted: true } },
    ]) });
    return true;
  } });
  return mock;
}

async function expectFits(page: Page, width: number) {
  const set = page.locator('.t-chat-blocks').first();
  await expect(set).toBeVisible();
  for (const box of [set, ...await set.locator('.t-cb-card').all()]) {
    await expect.poll(async () => {
      const rect = await box.boundingBox();
      return rect ? rect.x + rect.width : Infinity;
    }).toBeLessThanOrEqual(width + 1);
    expect(await box.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
}

const blockCard = (page: Page, id: string) => page.locator(`.t-chat-blocks [data-block-id="${id}"]`);
const pollCard = (page: Page, id = 'cb-poll') => blockCard(page, id);
const formCard = (page: Page, id = 'cb-form') => blockCard(page, id);

/** One seeded thread: a user message, then a reply that showed `blocks`, then `after`. */
function seededThread(id: string, title: string, blocks: unknown[], after: Array<Record<string, unknown>> = []) {
  return {
    trees: [{ id: `${id}-tree`, workspace_id: 'blocks-ws', root_node_id: id, name: title, created_at: 1, last_active_at: 1 }],
    nodes: [{ id, workspace_id: 'blocks-ws', tree_id: `${id}-tree`, kind: 'chat', title, runtime_id: 'kiro', status: 'idle', created_at: 1 }],
    messages: [
      { id: `${id}-u`, node_id: id, role: 'user', seq: 0, content: 'Help me plan a trip' },
      { id: `${id}-a`, node_id: id, role: 'assistant', seq: 1, content: `A few details first.\n\n${title}`,
        blocks: JSON.stringify([
          { id: `${id}-a-b-0`, kind: 'answer', rawText: 'A few details first.' },
          { id: `${id}-a-b-1`, kind: 'blocks', blocks, title, fallbackText: title },
        ]) },
      ...after.map((message, i) => ({ node_id: id, seq: 2 + i, ...message })),
    ],
  };
}

function seededWorkspace(threads: Array<ReturnType<typeof seededThread>>): Workspace {
  return {
    workspace: { id: 'blocks-ws', name: 'Blocks history', active_tree_id: threads[0].trees[0].id, created_at: 1 },
    trees: threads.flatMap((t) => t.trees), nodes: threads.flatMap((t) => t.nodes), edges: [], contexts: [],
    messages: threads.flatMap((t) => t.messages),
  };
}

async function openThread(page: Page, id: string) {
  const row = page.locator(`.terminal-sidebar [data-sidebar-row="${id}"]`);
  const more = page.locator('.terminal-sidebar').getByRole('button', { name: /^Show \d+ more$/ });
  if (!(await row.count()) && (await more.count())) await more.first().click();
  await row.click();
  await expect(page.locator(`.terminal-pane[data-node-id="${id}"] .t-chat-blocks`)).toHaveCount(1);
}

/** On a phone the app opens on its list: a tap opens the thread. */
async function openOnPhone(page: Page, title: string) {
  await page.getByText(title, { exact: true }).first().tap();
  await expect(page.locator('.t-chat-blocks')).toHaveCount(1);
}

async function bootSeeded(page: Page, workspace: Workspace, replyDelayMs = 0): Promise<Mock> {
  const mock = await installBlocksBackend(page, [workspace], replyDelayMs);
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false })));
  await page.goto('/');
  return mock;
}

test.describe('chat blocks', () => {
  test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }));

  test('a reply draws its card and its stats; a vote sends one message in the same thread and turns the card into what was sent', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const mock = await installBlocksBackend(page);
    await bootWithWorkspace(page, 'Chat blocks');
    await page.locator(COMPOSER_EDITOR).first().fill('Help me plan a trip');
    await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();

    const set = page.locator('.t-chat-blocks');
    await expect(set).toHaveCount(1);
    // One title per card; the set's title names its region, and the agent's lead-in heads it.
    await expect(page.getByRole('region', { name: 'Trip' })).toBeVisible();
    await expect(set.getByRole('heading')).toHaveCount(0);
    await expect(set.locator('.t-cb-card')).toHaveCount(1);
    const poll = set.getByRole('group', { name: 'Which day should we leave?' });
    await expect(poll).toBeVisible();
    // The card is there only while it waits, so it does not say so.
    await expect(poll.locator('.run-chip')).toHaveCount(0);
    // The stats sit in one row in the reply's flow, with no frame of their own.
    await expect(set.locator('.t-cb-stats .t-cb-stat')).toHaveCount(2);
    await expect(set.getByText('$420')).toBeVisible();
    await expect(set.locator('.michi-doc-metric')).toHaveCount(0);
    // The finished show_blocks call has no row of its own once its card is drawn.
    await expect(page.locator('.terminal-message-assistant .agent-line-group')).toHaveCount(0);
    // Nothing in the blocks took focus from where the user was.
    expect(await page.evaluate(() => !!document.activeElement?.closest('.t-chat-blocks'))).toBe(false);
    await page.setViewportSize({ width: 1280, height: 900 });
    await expectFits(page, 1280);
    await page.screenshot({ path: `${SHOTS}/chat-blocks-desktop.png`, animations: 'disabled' });

    // Nothing to send until something is picked (ST-11); Skip is beside it.
    await expect(pollCard(page).getByRole('button', { name: 'Vote' })).toBeDisabled();
    await expect(pollCard(page).getByRole('button', { name: 'Skip' })).toBeEnabled();
    // The whole row is the radio's: Tab, the arrow keys and a tap anywhere on it pick.
    await pollCard(page).locator('.t-cb-opt', { hasText: 'Saturday' }).click();
    await expect(pollCard(page).getByRole('radio', { name: 'Saturday' })).toBeChecked();
    // Record the actual height tween in the answering commit; a delayed poll can miss it.
    const collapse = await pollCard(page).evaluateHandle(el => {
      const heights: number[] = [];
      const observer = new MutationObserver(() => {
        for (const animation of el.getAnimations({ subtree: true })) {
          if (!(animation.effect instanceof KeyframeEffect)) continue;
          const frames = animation.effect.getKeyframes();
          if (!frames.every(frame => typeof frame.height === 'string') || !frames.length) continue;
          heights.push(...frames.map(frame => parseFloat(String(frame.height))));
          observer.disconnect();
          return;
        }
      });
      observer.observe(el, { attributes: true, subtree: true, childList: true });
      return heights;
    });
    await pollCard(page).getByRole('button', { name: 'Vote' }).click();
    await expect.poll(() => collapse.evaluate(heights => heights.length === 2 && heights[0] > heights[1])).toBe(true);
    await collapse.dispose();
    await expect.poll(() => mock.sent.length).toBe(2);
    expect(mock.sent[1]).toEqual({ path: mock.sent[0].path, displayText: 'For “Which day should we leave?” I pick: Saturday',
      blockAnswer: { messageId: 'a-blocks-1', blockId: 'cb-poll', title: 'Which day should we leave?' } });
    // Stored under this reply (its assistant message id from turn_start) before it was sent.
    expect(mock.submissions.map((row) => row.blockId)).toEqual(['cb-poll']);
    expect(mock.submissions[0].host).toMatch(/^chat:[^:]+:a-blocks-1$/);
    // The answer is the person's message, under what was asked; the card is gone, and nothing says it twice.
    const answer = page.locator('.t-cb-answer');
    await expect(answer).toHaveCount(1);
    await expect(answer).toHaveText('Which day should we leave?Saturday');
    await expect(page.locator('[data-msg-id] .terminal-message-user.t-cb-answer')).toHaveCount(1);
    await expect(page.getByText('For “Which day should we leave?” I pick: Saturday', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Noted, thanks.', { exact: true })).toBeVisible();
    await expect(pollCard(page).getByRole('radio')).toHaveCount(0);
    await expect(pollCard(page).getByRole('button')).toHaveCount(0);
    await expect.poll(async () => (await pollCard(page).boundingBox())!.height).toBeLessThanOrEqual(1);
    expect(mock.sent).toHaveLength(2);

    await page.setViewportSize({ width: 390, height: 844 });
    await expectFits(page, 390);
    await set.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/chat-blocks-phone.png`, animations: 'disabled' });
    expect(errors).toEqual([]);
  });

  test('a stored reply draws its form card; the answers send once, take the focus and stay a receipt after a reload', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const mock = await bootSeeded(page, seededWorkspace([seededThread('blocks-node', 'Trip', [FORM, STATS[0]])]), 1_500);
    await openThread(page, 'blocks-node');
    const set = page.locator('.t-chat-blocks');
    expect(await set.locator('[data-block-id]').evaluateAll((els) => els.map((el) => el.getAttribute('data-block-id')))).toEqual(['cb-form', 'cb-stat']);
    await expect(page.getByText('A few details first.', { exact: true })).toBeVisible();
    // Nothing is marked required: a chat form sends what is filled in.
    await expect(formCard(page).getByText('*', { exact: true })).toHaveCount(0);
    await expectDecisionSize(formCard(page).locator('.t-cb-foot').getByRole('button'));

    await formCard(page).getByRole('textbox', { name: 'City' }).fill('Lisbon');
    await formCard(page).getByRole('textbox', { name: 'Nights' }).fill('3');
    await formCard(page).getByRole('button', { name: 'Send', exact: true }).click();
    // The receipt takes the place of the control that sent it, and the focus with it, while the reply is on its way.
    const receipt = formCard(page).getByRole('group', { name: 'Trip details' });
    await expect(receipt).toBeFocused();
    // The answer is the message, in brief; it opens to every field.
    const answer = page.locator('.t-cb-answer');
    await expect(answer).toHaveCount(1);
    await expect(answer).toHaveText('Trip detailsLisbon · 3');
    await expect.poll(() => mock.sent.length).toBe(1);
    expect(mock.sent[0]).toEqual({ path: expect.stringContaining('/chats/blocks-node/message'), displayText: 'Plan the trip with these details\n\n{"city":"Lisbon","nights":3}',
      blockAnswer: { messageId: 'blocks-node-a', blockId: 'cb-form', title: 'Trip details' } });
    expect(mock.submissions.map((row) => [row.host, row.blockId])).toEqual([['chat:blocks-node:blocks-node-a', 'cb-form']]);
    await expect(page.getByText('Noted, thanks.', { exact: true })).toBeVisible();

    await page.reload();
    await openThread(page, 'blocks-node');
    await expect(answer).toHaveText('Trip detailsLisbon · 3');
    await answer.getByRole('button', { expanded: false }).click();
    await expect(answer.locator('.t-cb-kv dt')).toHaveText(['City', 'Nights']);
    await expect(answer.locator('.t-cb-kv dd')).toHaveText(['Lisbon', '3']);
    // Edit is the same card again, starting from what was sent.
    await answer.getByRole('button', { name: 'Edit' }).click();
    const again = page.locator('[data-msg-id] .t-cb-card').filter({ hasText: 'Cancel' });
    await expect(again.getByRole('textbox', { name: 'City' })).toHaveValue('Lisbon');
    await again.getByRole('button', { name: 'Cancel' }).click();
    await expect(answer).toHaveCount(1);
    await expect(formCard(page).getByRole('textbox')).toHaveCount(0);
    await expect(formCard(page).getByRole('button')).toHaveCount(0);
    expect(mock.sent).toHaveLength(1);
    await page.screenshot({ path: `${SHOTS}/chat-blocks-reloaded.png`, animations: 'disabled' });
    expect(errors).toEqual([]);
  });

  test('a pick whose option is longer than the card wraps inside it', async ({ page }) => {
    const long = 'Add one probe in the shared service that every owner reports through, then split the metric by owner';
    const picks = { type: 'form', id: 'cb-picks', title: 'Decisions', prompt: 'Plan with these', fields: [
      { key: 'a', label: 'Timeout', type: 'select', options: ['Use the owner latency'] },
      { key: 'b', label: 'Metric', type: 'select', options: [long, 'Each owner'] },
      { key: 'c', label: 'Alarm', type: 'select', options: ['Split in two steps'] },
    ] };
    await bootSeeded(page, seededWorkspace([seededThread('picks-node', 'Picks', [picks])]));
    await openThread(page, 'picks-node');
    await formCard(page, 'cb-picks').getByRole('radio', { name: long }).check({ force: true });
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expectFits(page, width);
      for (const field of await formCard(page, 'cb-picks').locator('.t-cb-field').all()) {
        expect(await field.evaluate((el) => [...el.querySelectorAll('.t-cb-opt__text, .t-cb-chip')].every((option) => {
          const [box, part] = [el.getBoundingClientRect(), option.getBoundingClientRect()];
          return part.left >= box.left - 1 && part.right <= box.right + 1;
        }))).toBe(true);
      }
      await page.screenshot({ path: `${SHOTS}/chat-blocks-long-pick-${width}.png`, animations: 'disabled' });
    }
  });

  test('Skip sends nothing and the card says so, after a reload too; a message the person writes after a reply answers its open cards in the chat', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const poll = { type: 'poll', id: 'zh-poll', question: '哪天出发？', options: ['周日晚上', '周一一早'] };
    const actions = { type: 'actions', id: 'next-steps', buttons: [{ label: 'Book it', prompt: 'Book the trip as planned' }, { label: 'Not yet', prompt: 'Not yet' }] };
    const mock = await bootSeeded(page, seededWorkspace([
      seededThread('skip-node', 'Skip', [poll]),
      seededThread('past-node', 'Past', [{ ...poll, id: 'old-poll' }], [
        { id: 'past-u2', role: 'user', content: '算了，我直接说：周一早上走' },
        { id: 'past-a2', role: 'assistant', content: '好的，周一早上出发。' },
      ]),
      // Another thread's reply after it is not the person's message: the card still takes their answer.
      seededThread('relay-node', 'Relay', [{ ...poll, id: 'relay-poll' }], [
        { id: 'relay-u2', role: 'user', content: '[Thread reply] 行程表排好了。',
          metadata: JSON.stringify({ threadMessage: { fromNodeId: 'planner-node', fromTitle: 'Planner', kind: 'reply', hop: 1 } }) },
        { id: 'relay-a2', role: 'assistant', content: '行程表到了，出发时间等你定。' },
      ]),
      // A reply from before a reply was held to one card: answering one answers the rest in the chat.
      seededThread('pair-node', 'Pair', [FORM, POLL]),
      seededThread('next-node', 'Next', [actions]),
    ]));

    await openThread(page, 'skip-node');
    // A card the agent wrote in Chinese still words its own buttons and lines in English.
    // What the Vote sends is its description (and its tip), not a line on the card.
    await expect(pollCard(page, 'zh-poll').getByRole('button', { name: 'Vote' })).toHaveAccessibleDescription('Sends your pick');
    expect((await pollCard(page, 'zh-poll').getByText('Sends your pick').boundingBox())!.width).toBeLessThanOrEqual(1);
    await expect(pollCard(page, 'zh-poll').getByRole('button', { name: 'Vote' })).toBeDisabled();
    await pollCard(page, 'zh-poll').getByRole('button', { name: 'Skip' }).click();
    await expect(pollCard(page, 'zh-poll').getByText('Skipped', { exact: true })).toBeVisible();
    await expect(pollCard(page, 'zh-poll').getByRole('radio')).toHaveCount(0);
    await expect(pollCard(page, 'zh-poll').getByRole('button')).toHaveCount(0);
    expect(mock.submissions.map((row) => [row.blockId, row.value])).toEqual([['zh-poll', null]]);
    expect(mock.sent).toHaveLength(0);

    await openThread(page, 'past-node');
    // The message that answered is known, so the card links to it.
    await expect(pollCard(page, 'old-poll').getByRole('button', { name: 'Answered in chat ↓' })).toBeVisible();
    await expect(pollCard(page, 'old-poll').getByRole('radio')).toHaveCount(0);
    await expect(pollCard(page, 'old-poll').getByRole('button')).toHaveCount(1);

    await openThread(page, 'relay-node');
    await expect(pollCard(page, 'relay-poll').getByRole('radio')).toHaveCount(2);
    await expect(pollCard(page, 'relay-poll').getByRole('button', { name: 'Skip' })).toBeVisible();
    await expect(pollCard(page, 'relay-poll').getByText('Answered in chat', { exact: true })).toHaveCount(0);

    await openThread(page, 'pair-node');
    await pollCard(page).locator('.t-cb-opt', { hasText: 'Friday' }).click();
    await pollCard(page).getByRole('button', { name: 'Vote' }).click();
    await expect.poll(() => mock.sent.length).toBe(1);
    await expect(page.locator('.t-cb-answer')).toHaveText('Which day should we leave?Friday');
    await expect(formCard(page).getByText('Answered in chat ↓', { exact: true })).toBeVisible();
    await expect(formCard(page).getByRole('textbox')).toHaveCount(0);

    // Buttons: each card says what it sends; the press is the answer, and Skip is there too.
    await openThread(page, 'next-node');
    const next = blockCard(page, 'next-steps');
    await expect(next.getByRole('button', { name: 'Skip' })).toBeVisible();
    await next.getByRole('button', { name: /^Book it/ }).click();
    await expect.poll(() => mock.sent.length).toBe(2);
    expect(mock.sent[1]).toMatchObject({ displayText: 'Book the trip as planned', blockAnswer: { messageId: 'next-node-a', blockId: 'next-steps', title: 'Book it' } });
    // The button pressed is the answer, and opens to the words it sent.
    const booked = page.locator('.terminal-pane[data-node-id="next-node"] .t-cb-answer');
    await expect(booked).toHaveText('Book it');
    await booked.getByRole('button', { name: 'Book it' }).click();
    await expect(booked).toContainText('Book the trip as planned');
    await expect(next.getByRole('button')).toHaveCount(0);

    await page.reload();
    await openThread(page, 'skip-node');
    await expect(pollCard(page, 'zh-poll').getByText('Skipped', { exact: true })).toBeVisible();
    await openThread(page, 'pair-node');
    await expect(page.locator('.terminal-pane[data-node-id="pair-node"] .t-cb-answer')).toHaveText('Which day should we leave?Friday');
    await expect(formCard(page).getByText('Answered in chat ↓', { exact: true })).toBeVisible();
    expect(mock.sent).toHaveLength(2);
    expect(errors).toEqual([]);
  });

  test('every kind of card and field fits a phone and a wide pane', async ({ page }) => {
    const kinds = { type: 'form', id: 'cb-kinds', title: 'Every kind of field', prompt: 'Go', fields: [
      { key: 'a', label: 'Layout', type: 'select', options: ['Keep the button beside Send (recommended)', 'In the menu: cleaner, harder to find'], default: 'Keep the button beside Send (recommended)' },
      { key: 'b', label: 'Limit', type: 'number', min: 0, max: 5000, unit: 'CAD', default: 300, help: 'Per person, without wine' },
      { key: 'c', label: 'Rating', type: 'slider', min: 1, max: 5, step: 1, default: 3 },
      { key: 'd', label: 'Share', type: 'slider', min: 0, max: 100, step: 10, unit: '%', default: 60 },
      { key: 'e', label: 'Leave on', type: 'date', default: '2027-02-24' },
      { key: 'f', label: 'Shared table is fine', type: 'checkbox', default: true },
    ] };
    const pick = { type: 'choice', id: 'cb-where', question: 'Where should the branch button go?', options: ['Beside Send: always in view (recommended)', 'In the long-press menu: the cleanest', 'Keep the pill'], selected: 0 };
    const next = { type: 'actions', id: 'cb-next', buttons: [{ label: 'Build it', prompt: 'Build this version, then show me screenshots.' }, { label: 'One more round', prompt: 'Don’t build yet. Show me a tighter one.' }] };
    await bootSeeded(page, seededWorkspace([
      seededThread('dinner-node', 'Dinner', [DINNER]), seededThread('kinds-node', 'Kinds', [kinds]),
      seededThread('where-node', 'Where', [pick]), seededThread('next-node', 'Next', [next]),
    ]));
    for (const [id, card] of [['kinds-node', 'cb-kinds'], ['where-node', 'cb-where'], ['next-node', 'cb-next'], ['dinner-node', 'cb-dinner']]) {
      await page.setViewportSize({ width: 1280, height: 900 });
      await openThread(page, id);
      for (const [width, height] of [[1280, 900], [390, 844]]) {
        await page.setViewportSize({ width, height });
        await expectFits(page, width);
        await page.evaluate(() => document.fonts.ready);
        await blockCard(page, card).screenshot({ path: `${SHOTS}/${card}-${width}.png`, animations: 'disabled' });
      }
    }
  });

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

    test('a form taller than the pane keeps Send in view, just over the composer', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 620 });
      await bootSeeded(page, seededWorkspace([seededThread('dinner-node', 'Dinner', [DINNER])]));
      await openOnPhone(page, 'Dinner');
      const card = formCard(page, 'cb-dinner');
      const send = card.getByRole('button', { name: 'Send' });
      await expect(card).toBeVisible();
      await page.locator('.terminal-pane__transcript').evaluate((el) => { el.scrollTop = 0; });
      /** The room between the held footer and the composer, and what a tap in it, or on Send, lands on. */
      const held = () => send.evaluate((el) => {
        const foot = el.closest('.t-cb-foot')!;
        const box = foot.getBoundingClientRect();
        const at = (x: number, y: number) => document.elementFromPoint(x, y);
        const button = el.getBoundingClientRect();
        const under = at(box.x + 40, box.bottom + 4);
        return {
          gap: Math.round(el.closest('.terminal-pane')!.querySelector('.terminal-composer__input')!.getBoundingClientRect().top - box.bottom) <= 24,
          send: el.contains(at(button.x + button.width / 2, button.y + button.height / 2)),
          covered: !under?.closest('.t-cb-card') || foot.contains(under),
        };
      });
      await expect.poll(held).toEqual({ gap: true, send: true, covered: true });
      await page.screenshot({ path: `${SHOTS}/dinner-tall.png`, animations: 'disabled' });
      await card.getByRole('radio', { name: '东京' }).check({ force: true });
      await send.tap();
      await expect(page.locator('.t-cb-answer')).toHaveText('餐厅条件东京 · 2 人 · 税和小费，不喝酒 · 5/10 周一 – 5/14 周五 · 都可以');
      await expect(page.getByText('Noted, thanks.', { exact: true })).toBeVisible();
      await page.screenshot({ path: `${SHOTS}/dinner-sent.png`, animations: 'disabled' });
    });

    test('everything pressed on a card is 44px tall, and the person’s own answer opens from its pencil', async ({ page }) => {
      const form = { type: 'form', id: 'cb-touch', title: '餐厅条件', prompt: '按这些条件查：', fields: [
        { key: 'city', label: '城市', type: 'select', options: ['罗马', '东京', '巴黎'] },
        { key: 'people', label: '人数', type: 'number', min: 1, max: 14, unit: '人', default: 2 },
        { key: 'dates', label: '哪几天可以', type: 'multiselect', options: DAYS, default: DAYS },
        { key: 'plan', label: '座位', type: 'select', options: ['靠窗（推荐）', '都可以'], default: '靠窗（推荐）' },
      ] };
      await bootSeeded(page, seededWorkspace([seededThread('touch-node', 'Touch', [form])]));
      await openOnPhone(page, 'Touch');
      const card = formCard(page, 'cb-touch');
      await expect(card).toBeVisible();
      const short = await card.evaluate((el) => [...el.querySelectorAll('.t-cb-chip, .t-cb-opt, .t-cb-own, .t-cb-step button')]
        .filter((part) => part.getBoundingClientRect().height < 43.5).map((part) => part.textContent));
      expect(short).toEqual([]);
      const own = card.getByRole('textbox', { name: '城市: Other' });
      expect((await own.boundingBox())!.width).toBeLessThan(60);
      await page.screenshot({ path: `${SHOTS}/touch.png`, animations: 'disabled' });
      await own.tap();
      await own.fill('大阪');
      expect((await own.boundingBox())!.width).toBeGreaterThan(120);
      await page.screenshot({ path: `${SHOTS}/touch-own.png`, animations: 'disabled' });
      await card.getByRole('button', { name: 'Send' }).tap();
      await expect(page.locator('.t-cb-answer')).toContainText('大阪 · 2 人');
    });
  });
});
