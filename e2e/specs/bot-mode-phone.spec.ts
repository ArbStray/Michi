import { expect, test } from '@playwright/test';
import { bootBots, createBotsMock, openBots } from '../fixtures/botsFixtures';
import { composerEditor } from '../fixtures/shell';
import { expectTranscriptWithinPane } from '../fixtures/transcriptScrubber';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test('phone Bot transcript stays inside its pane before and after scrolling', async ({ page }) => {
  const mock = createBotsMock();
  const reply = `${Array(12).fill('Each answer runs long enough that the conversation spans many screens.').join('\n\n')}\n\nEnd of phone reply.`;
  await mock.install(page, true, { streamEvents: [
    { event: 'chunk', data: { text: reply } },
    { event: 'done', data: { stopReason: 'end_turn' } },
  ] });
  await page.goto('/');
  await openBots(page);
  const main = page.locator('[data-bot-page="chat"]');
  const pane = main.locator('.terminal-pane');
  const transcript = pane.locator('.terminal-pane__transcript');
  const handle = pane.locator('.transcript-scrubber__handle');

  for (let i = 1; i <= 2; i++) {
    await composerEditor(main).fill(`Phone message ${i}`);
    await main.getByRole('button', { name: 'Send (Enter)', exact: true }).tap();
    await expect(pane.locator('.terminal-message-assistant')).toHaveCount(i + 1);
    await expect(pane.locator('.terminal-message-assistant').last()).toContainText('End of phone reply.');
    await expect(main.getByRole('button', { name: 'Send (Enter)', exact: true })).toBeVisible();
  }
  await expect(handle).not.toHaveAttribute('data-shown', '');
  await expectTranscriptWithinPane(pane);

  // A fourth question makes the long conversation's handle available.
  await composerEditor(main).fill('One more question for the scrubber');
  await main.getByRole('button', { name: 'Send (Enter)', exact: true }).tap();
  await expect(pane.locator('.terminal-message-assistant')).toHaveCount(4);
  await expect(pane.locator('.terminal-message-assistant').last()).toContainText('End of phone reply.');
  await expect(transcript).toHaveAttribute('data-scrubber', '');
  await transcript.evaluate((element) => {
    element.dispatchEvent(new Event('touchstart'));
    element.scrollTop = element.scrollHeight / 2;
  });
  await expect(handle).toHaveAttribute('data-shown', '');
  await expectTranscriptWithinPane(pane);
  await expect(handle).not.toHaveAttribute('data-shown', '', { timeout: 5000 });
  await expectTranscriptWithinPane(pane);
});

test('phone Back steps task → Tasks → main chat → Bot list, preserving the main chat', async ({ page }) => {
  await bootBots(page, createBotsMock());
  await openBots(page);
  const main = page.locator('[data-bot-page="chat"]');
  await expect(main).toHaveAttribute('data-shown', 'true');
  await expect(main).toContainText('Builder main chat history stays here.');
  await composerEditor(main).fill('Phone draft still here');
  await main.evaluate((node) => { node.setAttribute('data-e2e-main', 'original'); });
  await main.getByRole('button', { name: 'Tasks', exact: true }).tap();
  const tasks = page.locator('[data-bot-page="tasks"]');
  await expect(tasks).toHaveAttribute('data-shown', 'true');
  await tasks.locator('.bot-task-row').filter({ hasText: 'Review phone keyboard' }).tap();
  await expect(page.locator('[data-bot-page="task"]')).toHaveAttribute('data-shown', 'true');
  await expect(page.locator('[data-bot-page="task"]')).toContainText('Reviewer');
  await expect(main).toHaveAttribute('aria-hidden', 'true');
  await expect(page.locator('[data-bot-pane]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Go back', exact: true }).tap();
  await expect(tasks).toHaveAttribute('data-shown', 'true');
  await page.getByRole('button', { name: 'Go back', exact: true }).tap();
  await expect(main).toHaveAttribute('data-shown', 'true');
  await expect(main).toHaveAttribute('data-e2e-main', 'original');
  await expect(composerEditor(main)).toHaveText('Phone draft still here');
  await expect(main).toContainText('Builder main chat history stays here.');
  await page.getByRole('button', { name: 'Go back', exact: true }).tap();
  await expect(page.locator('[data-bot-page="bots"]')).toHaveAttribute('data-shown', 'true');
  await expect(page.locator('[data-bot-row="builder"]:visible')).toBeVisible();
});

test('phone: a branch opens as a page over the conversation it was made from, and Back returns there', async ({ page }) => {
  await bootBots(page, createBotsMock());
  await openBots(page);
  const main = page.locator('[data-bot-page="chat"]');
  await main.evaluate((node) => { node.setAttribute('data-e2e-main', 'original'); });
  await main.getByRole('button', { name: 'Open branch: Main chat branch', exact: true }).tap();
  const branch = page.locator('[data-bot-page="branch"]');
  await expect(branch).toHaveAttribute('data-shown', 'true');
  await expect(branch.getByRole('heading', { name: 'Main chat branch', exact: true })).toBeVisible();
  await expect(branch).toContainText('Main chat branch history stays here.');
  await expect(main).toHaveAttribute('aria-hidden', 'true');
  await page.getByRole('button', { name: 'Go back', exact: true }).tap();
  await expect(main).toHaveAttribute('data-shown', 'true');
  await expect(main).toHaveAttribute('data-e2e-main', 'original');
  await expect(branch).toHaveCount(0);

  // A task's branch pushes over its task, and Back steps branch → task → Tasks.
  await main.getByRole('button', { name: 'Tasks', exact: true }).tap();
  await page.locator('[data-bot-page="tasks"] .bot-task-row').filter({ hasText: 'Fix phone keyboard' }).tap();
  const task = page.locator('[data-bot-page="task"]');
  await task.getByRole('button', { name: 'Open branch: Bot-only branch', exact: true }).tap();
  await expect(branch).toHaveAttribute('data-shown', 'true');
  await expect(branch.getByRole('button', { name: /^From Fix phone keyboard/ })).toBeVisible();
  await page.getByRole('button', { name: 'Go back', exact: true }).tap();
  await expect(task).toHaveAttribute('data-shown', 'true');
  await page.getByRole('button', { name: 'Go back', exact: true }).tap();
  await expect(page.locator('[data-bot-page="tasks"]')).toHaveAttribute('data-shown', 'true');
});
