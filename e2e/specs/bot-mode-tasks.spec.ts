import { expect, test } from '@playwright/test';
import { bootBots, createBotsMock, openBots } from '../fixtures/botsFixtures';
import { controlledStreamState, installControlledChatStream, pushChatStream } from '../fixtures/controlledChatStream';
import { composerEditor } from '../fixtures/shell';
import { approvalArmed } from '../fixtures/approvalArm';

test.use({ viewport: { width: 1440, height: 900 } });

test('Tasks groups waiting oldest first, includes failures and outgoing owners, and folds Done', async ({ page }) => {
  const mock = createBotsMock();
  Object.assign(mock.task('handoff'), { state: 'waiting_user', status: 'waiting',
    request: { id: 'foreign-question', kind: 'choice', short: 'Review scope?', since: Date.now() - 2_000_000 } });
  await bootBots(page, mock);
  await openBots(page);
  const panel = page.getByRole('complementary', { name: 'Builder tasks', exact: true });
  const waiting = panel.getByRole('region', { name: 'Needs you 4', exact: true });
  await expect(waiting.locator('.bot-task-row__name')).toHaveText([
    'Choose migration', 'Review phone keyboard', 'Export PDF', 'Publish review',
  ]);
  const outgoing = waiting.getByRole('button', { name: /Review phone keyboard/ });
  await expect(outgoing.locator('.bot-avatar__mark')).toHaveAttribute('data-shape', 'diamond');
  await expect(outgoing).toContainText('Reviewer');
  await expect(panel.getByRole('region', { name: 'Running 2', exact: true }).locator('.bot-task-row')).toHaveCount(2);
  await expect(panel.getByRole('region', { name: 'To do 2', exact: true }).locator('.bot-task-row')).toHaveCount(2);
  const done = panel.getByRole('button', { name: /^Done/ });
  await expect(done).toHaveAttribute('aria-expanded', 'false');
  await expect(panel.getByRole('button', { name: /Completed alignment/ })).toHaveCount(0);
  await done.click();
  await expect(panel.getByRole('button', { name: /Completed alignment/ })).toBeVisible();
  await expect(panel.getByRole('button', { name: /Old completed task/ })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: '1 older · ⌘K' })).toBeVisible();
});

test('an empty To do group is absent', async ({ page }) => {
  const mock = createBotsMock();
  mock.tasks.splice(0, mock.tasks.length, ...mock.tasks.filter((task) => !['idle', 'stopped'].includes(task.state)));
  await bootBots(page, mock);
  await openBots(page);
  await expect(page.getByRole('complementary', { name: 'Builder tasks' }).getByRole('heading', { name: /^To do/ })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: /^Running/ })).toBeVisible();
});

test('foreign task keeps its host, shows source, goal and current Step; Stop then Mark done carry the row identity', async ({ page }) => {
  const mock = createBotsMock();
  const task = mock.task('handoff');
  await bootBots(page, mock);
  await openBots(page);
  await page.locator('.bot-task-row').filter({ hasText: task.title }).click();
  const detail = page.getByRole('region', { name: task.title, exact: true });
  await expect(page.getByRole('region', { name: 'Main chat', exact: true })).toContainText('Builder main chat history stays here.');
  await expect(detail).toContainText('Reviewer');
  await expect(detail.getByRole('button', { name: /From Fix phone keyboard/ })).toBeVisible();
  await expect(detail).toContainText(task.goal);
  await expect(detail.getByRole('region', { name: 'Steps' })).toContainText('Now:Check patch');
  await detail.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect.poll(() => mock.requests.filter((req) => req.path.endsWith('/handoff/stop'))).toEqual([
    expect.objectContaining({ method: 'POST', body: { workspaceId: task.ref.workspaceId, databaseId: task.ref.databaseId } }),
  ]);
  await expect(detail.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  // The stopped row revision, returned by Stop, must be the one Mark done sends.
  const stoppedRev = task.rev;
  await detail.getByRole('button', { name: 'Mark done', exact: true }).click();
  await expect.poll(() => mock.requests.filter((req) => req.path.endsWith('/handoff/done'))).toEqual([
    expect.objectContaining({ method: 'POST', body: {
      workspaceId: task.ref.workspaceId, databaseId: task.ref.databaseId, expectRev: stoppedRev,
    } }),
  ]);
  await expect(detail.getByRole('button', { name: 'Mark done', exact: true })).toHaveCount(0);
  await expect(page.locator('[data-bot-row="builder"]')).toHaveAttribute('aria-current', 'true');
});

test('Steps show the current milestone and latest three completed, then disclose earlier history', async ({ page }) => {
  const mock = createBotsMock();
  await bootBots(page, mock);
  await openBots(page);
  await page.locator('.bot-task-row').filter({ hasText: 'Fix phone keyboard' }).click();
  const steps = page.getByRole('region', { name: 'Steps', exact: true });
  await expect(steps.locator('.bot-step__text')).toHaveText([
    'Run tests', 'Milestone 5: Checked 5', 'Milestone 4: Checked 4', 'Milestone 3: Checked 3',
  ]);
  await steps.getByRole('button', { name: '2 earlier' }).click();
  await expect(steps).toContainText('Milestone 2');
  await expect(steps).toContainText('Milestone 1');
});

test('open beside keeps the main chat and replaces the oldest of only two extra panes', async ({ page }) => {
  const mock = createBotsMock();
  await bootBots(page, mock);
  await openBots(page);
  const main = page.getByRole('region', { name: 'Main chat', exact: true });
  await composerEditor(main).fill('Keep this host draft');
  // A DOM identity marker proves the main conversation is never remounted.
  await main.evaluate((node) => { node.setAttribute('data-e2e-main', 'original'); });
  for (const rowId of ['running', 'asking', 'handoff']) {
    await page.locator('.bot-task-row').filter({ hasText: mock.task(rowId).title }).click();
    await page.getByRole('button', { name: 'Open beside the main chat', exact: true }).click();
    await expect(page.locator('[data-bot-pane]')).toHaveCount(rowId === 'running' ? 2 : 3);
  }
  await expect(main).toHaveAttribute('data-e2e-main', 'original');
  await expect(main).toContainText('Builder main chat history stays here.');
  await expect(composerEditor(main)).toHaveText('Keep this host draft');
  const panes = page.locator('[data-bot-pane]:not([data-bot-pane="main"])');
  await expect(panes).toHaveCount(2);
  await expect(page.locator('[data-bot-pane$="/running"]')).toHaveCount(0);
  await expect(page.locator('[data-bot-pane$="/asking"]')).toBeVisible();
  await expect(page.locator('[data-bot-pane$="/handoff"]')).toBeVisible();
  expect(mock.requests.filter((req) => /\/(stop|cancel)$/.test(req.path))).toEqual([]);
});

test('a branch of the main chat and of a task opens in the Bot panel from its row, with Back; the main chat stays and no Dashboard pane is made', async ({ page }) => {
  await bootBots(page, createBotsMock());
  await openBots(page);
  const main = page.getByRole('region', { name: 'Main chat', exact: true });
  await main.evaluate((node) => { node.setAttribute('data-e2e-main', 'original'); });
  // A main chat's branch, from its row under the reply it was made from.
  await main.getByRole('button', { name: 'Open branch: Main chat branch', exact: true }).click();
  const panel = page.locator('[data-bot-panel="branch"]');
  await expect(panel.getByRole('heading', { name: 'Main chat branch', exact: true })).toBeVisible();
  await expect(panel).toContainText('Main chat branch history stays here.');
  await expect(panel.getByRole('button', { name: /^From Builder · main chat/ })).toBeVisible();
  await expect(main).toHaveAttribute('data-e2e-main', 'original');
  await expect(main).toContainText('Builder main chat history stays here.');
  await expect(page.locator('[data-bot-pane]')).toHaveCount(1);
  await panel.getByRole('button', { name: 'Tasks', exact: true }).click();
  await expect(page.locator('[data-bot-panel="tasks"]')).toBeVisible();

  // A task's branch, from the task in the panel: it says which task it hangs under, and Back returns to that task.
  await page.locator('.bot-task-row').filter({ hasText: 'Fix phone keyboard' }).click();
  const task = page.locator('[data-bot-panel="task"]');
  await task.getByRole('button', { name: 'Open branch: Bot-only branch', exact: true }).click();
  await expect(panel.getByRole('heading', { name: 'Bot-only branch', exact: true })).toBeVisible();
  await expect(panel).toContainText('Bot-only branch history stays here.');
  await expect(panel.getByRole('button', { name: /^From Fix phone keyboard/ })).toBeVisible();
  await panel.getByRole('button', { name: 'Fix phone keyboard', exact: true }).click();
  await expect(task.getByRole('heading', { name: 'Fix phone keyboard', exact: true })).toBeVisible();
  await expect(main).toHaveAttribute('data-e2e-main', 'original');

  await page.getByRole('navigation', { name: 'Areas' }).locator('[data-area="conversations"]').click();
  await expect(page.locator('.bot-mode')).toHaveCount(0);
  await expect(page.locator('[data-node-id="bot-branch"], [data-node-id="bot-main-branch"]')).toHaveCount(0);
});

test('a branch made from a selection in the main chat opens in the Bot panel at once and again from its row, and never joins the Dashboard or the sidebar', async ({ page }) => {
  const mock = createBotsMock();
  await installControlledChatStream(page);
  await bootBots(page, mock);
  await openBots(page);
  const main = page.getByRole('region', { name: 'Main chat', exact: true });
  const paragraph = main.locator('.terminal-message-assistant p').filter({ hasText: 'Builder main chat history stays here.' });
  const box = (await paragraph.boundingBox())!;
  await page.mouse.click(box.x + 40, box.y + box.height / 2, { clickCount: 3 });
  await page.getByRole('group', { name: 'Selection actions' }).getByRole('button', { name: 'Branch', exact: true }).click();
  await page.getByRole('textbox', { name: 'Branch from selection' }).fill('Which files change?');
  await page.keyboard.press('Enter');
  // The branch opens in the panel as it is made (spec UI16); the main chat stays.
  await expect.poll(async () => (await controlledStreamState(page)).requests.length).toBe(1);
  const panel = page.locator('[data-bot-panel="branch"]');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('Which files change?');
  await expect(panel.getByRole('button', { name: /^From Builder · main chat/ })).toBeVisible();
  await expect(main).toContainText('Builder main chat history stays here.');
  await panel.getByRole('button', { name: 'Tasks', exact: true }).click();
  await expect(page.locator('[data-bot-panel="tasks"]')).toBeVisible();
  // Its row under the reply opens it again.
  const row = main.getByRole('button', { name: /^Open branch: (?!Main chat branch)/ });
  await expect(row).toHaveCount(1);
  await row.click();
  await expect(panel).toContainText('Which files change?');

  await page.getByRole('navigation', { name: 'Areas' }).locator('[data-area="conversations"]').click();
  await expect(page.locator('.bot-mode')).toHaveCount(0);
  const sidebar = page.locator('aside.terminal-sidebar');
  await expect(sidebar.getByText('Ordinary conversation', { exact: true }).first()).toBeVisible();
  await expect(sidebar).not.toContainText('Which files change?');
  await expect(page.locator('.terminal-pane').filter({ hasText: 'Which files change?' })).toHaveCount(0);
});

test('an open_task result makes a receipt without opening it; clicking opens the task', async ({ page }) => {
  const mock = createBotsMock();
  const task = mock.task('running');
  await installControlledChatStream(page);
  await bootBots(page, mock);
  await openBots(page);
  const main = page.getByRole('region', { name: 'Main chat', exact: true });
  await composerEditor(main).fill('Fix the phone keyboard');
  await main.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect.poll(async () => (await controlledStreamState(page)).requests.length).toBe(1);
  await pushChatStream(page, [
    { event: 'tool_call', data: { toolCallId: 'open-task-1', title: 'mcp__michi_internal__open_task', kind: 'other',
      status: 'in_progress', inputJson: JSON.stringify({ title: task.title, goal: task.goal }) } },
    { event: 'tool_call_update', data: { toolCallId: 'open-task-1', title: 'mcp__michi_internal__open_task', status: 'completed',
      output: JSON.stringify({ task: task.ref, botId: task.botId, sessionNodeId: task.sessionNodeId, title: task.title }) } },
    { event: 'done', data: { stopReason: 'end_turn' } },
  ], true);
  const receipt = main.locator('.bot-task-receipt');
  await expect(receipt).toContainText(task.title);
  await expect(page.locator('[data-bot-panel="tasks"]')).toBeVisible();
  await expect(page.locator('.bot-task-detail')).toHaveCount(0);
  await receipt.click();
  await expect(page.getByRole('region', { name: task.title, exact: true })).toBeVisible();
  await expect(main).toContainText('Builder main chat history stays here.');
});

for (const [label, optionId] of [['Allow once', 'once'], ['Deny', 'deny']] as const) {
  test(`approval reason, command and cwd stay on the one card; ${label} answers only that request`, async ({ page }) => {
    const mock = createBotsMock({ approval: true });
    await bootBots(page, mock);
    await openBots(page);
    await page.locator('.bot-task-row').filter({ hasText: 'Publish review' }).click();
    const card = page.getByRole('group', { name: 'Permission request', exact: true });
    await expect(card).toHaveCount(1);
    await expect(card).toContainText('review-demo publish draft-7');
    await expect(card).toContainText('/work/review');
    await expect(card).toContainText('Builder suggests Allow: I checked the draft; publishing is an outbound action.');
    await expect(page.getByRole('button', { name: 'Allow once', exact: true })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Deny', exact: true })).toHaveCount(1);
    await expect(page.getByRole('region', { name: 'Main chat', exact: true }).getByRole('button', { name: /Allow|Deny/ })).toHaveCount(0);
    await approvalArmed(page);
    await card.getByRole('button', { name: label, exact: true }).click();
    await expect.poll(() => mock.requests.filter((req) => req.path.endsWith('/permission-response'))).toEqual([
      expect.objectContaining({ method: 'POST', path: '/chats/session-approval/permission-response',
        body: expect.objectContaining({ requestId: 42, optionId }) }),
    ]);
  });
}

test('bots_changed refreshes the named task row on the same background connection without a reload', async ({ page }) => {
  const mock = createBotsMock();
  await bootBots(page, mock);
  await openBots(page);
  const row = page.locator('.bot-task-row').filter({ hasText: 'Fix phone keyboard' });
  await expect(row).toContainText('Run tests');
  await page.evaluate(() => { document.body.dataset.e2eDocument = 'original'; });
  const connections = await mock.feedConnections(page);
  const before = mock.requests.length;
  const task = mock.task('running');
  task.steps[5] = { ...task.steps[5], text: 'Verify phone' };
  task.rev++;
  await mock.pushChanged(page, { change: 'task', botId: task.botId, workspaceId: task.ref.workspaceId, rowId: task.ref.rowId, at: Date.now() });
  await expect(row).toContainText('Verify phone');
  await expect(page.locator('body')).toHaveAttribute('data-e2e-document', 'original');
  expect(await mock.feedConnections(page)).toBe(connections);
  expect(mock.requests.slice(before).filter((req) => req.path === '/bots/builder/tasks/running')).toEqual([
    expect.objectContaining({ method: 'GET', query: { workspaceId: task.ref.workspaceId, databaseId: task.ref.databaseId } }),
  ]);
  expect(mock.requests.slice(before).filter((req) => /^\/bots\/[^/]+\/tasks$/.test(req.path))).toEqual([]);
});
