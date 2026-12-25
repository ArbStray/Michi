import { expect, test } from '@playwright/test';
import { bootWithWorkspace } from '../fixtures/mockApi';
import { installComposerModels } from '../fixtures/composerModels';
import { leaveSettings, openSettings } from '../fixtures/shell';

test('scopes Workflows to the selected runtime and hides unavailable runtimes in Settings and composer', async ({ page }) => {
  const { status } = await installComposerModels(page);
  Object.assign(status, { runtime: 'kiro', label: 'Kiro', workflowRuntimes: ['kiro'], workflowsByRuntime: { kiro: true } });
  status.availableRuntimes = status.availableRuntimes.map((runtime) => runtime.id === 'kiro' ? { ...runtime, available: true } : runtime);
  status.availableRuntimes.push({ id: 'crew', label: 'Kiro Crew', available: false });
  await bootWithWorkspace(page, 'Runtime visibility');
  await openSettings(page, 'Runtime (global)');
  await expect(page.getByRole('switch', { name: 'Workflows for Kiro' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: /^New chats/ }).click();
  const defaults = page.getByRole('dialog', { name: 'Model settings' });
  await expect(defaults.getByRole('button', { name: /Kiro Crew/ })).toHaveCount(0);
  await defaults.getByRole('button', { name: 'Claude', exact: true }).click();
  await defaults.getByRole('menuitemradio', { name: 'Claude Sonnet 4.6', exact: true }).click();
  await expect(page.getByRole('switch', { name: /Workflows/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await leaveSettings(page);
  await page.getByRole('button', { name: /^Model settings:/ }).click();
  const picker = page.getByRole('dialog', { name: 'Model settings' });
  await expect(picker.getByRole('menuitemradio', { name: 'Claude Sonnet 4.6', exact: true })).toBeVisible();
  await expect(picker.getByRole('button', { name: 'Codex', exact: true })).toBeVisible();
  await expect(picker.getByRole('button', { name: /Kiro Crew/ })).toHaveCount(0);
});
