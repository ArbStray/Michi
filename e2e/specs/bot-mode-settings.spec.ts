import { expect, test } from '@playwright/test';
import { bootBots, createBotsMock, openBots } from '../fixtures/botsFixtures';

test.use({ viewport: { width: 1440, height: 900 } });

test('New Bot has no permission or memory setting and creates the Bot with Trust, Michi Memory and every ledger', async ({ page }) => {
  const mock = createBotsMock();
  await mock.install(page, true, { custom: async (route) => {
    if (!new URL(route.request().url()).pathname.endsWith('/agent/runtime-catalog')) return false;
    await route.fulfill({ json: {
      models: [{ id: 'mock-model', label: 'Mock model', isDefault: true }, { id: 'alternate-model', label: 'Alternate model' }],
      providers: [], capabilities: { models: true, modes: false, permissions: true, nativeResume: false },
    } });
    return true;
  } });
  await page.goto('/');
  await expect(page.locator('.home-page')).toBeVisible();
  await openBots(page);
  await page.getByRole('button', { name: 'New Bot', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New Bot', exact: true });
  await expect(dialog.getByRole('textbox', { name: 'Name', exact: true })).toBeVisible();
  await expect(dialog.getByRole('radiogroup', { name: 'Permissions', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('group', { name: 'Can read', exact: true })).toHaveCount(0);
  await expect(dialog.getByText('Memory', { exact: true })).toHaveCount(0);
  await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Planner');
  await dialog.getByRole('textbox', { name: 'Role', exact: true }).fill('Plan releases');
  await dialog.getByRole('button', { name: /^Model / }).click();
  const picker = page.getByRole('dialog', { name: 'Model settings', exact: true });
  await picker.getByRole('button', { name: /^Select model:/ }).click();
  await picker.getByRole('menuitemradio', { name: 'Alternate model' }).click();
  await expect(picker.getByRole('button', { name: 'Select model: Alternate model' })).toBeVisible();
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect.poll(() => mock.requests.filter((req) => req.method === 'POST' && req.path === '/bots')).toEqual([
    expect.objectContaining({ body: expect.objectContaining({
      name: 'Planner', role: 'Plan releases', permissionTier: 'trust', memoryMode: 'shared', readExclusions: [],
      runtime: { runtimeId: 'mock', providerId: null, modelId: 'alternate-model', reasoning: null },
    }) }),
  ]);
  await expect(dialog).toHaveCount(0);
});

test('Michi has no Name row; Save sends only the changed field and original revision', async ({ page }) => {
  const mock = createBotsMock();
  await bootBots(page, mock);
  await openBots(page, 'michi');
  await page.getByRole('button', { name: 'Bot settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Bot settings', exact: true });
  await expect(dialog.getByRole('textbox', { name: 'Name', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('radiogroup', { name: 'Shape', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await dialog.getByRole('textbox', { name: 'Role', exact: true }).fill('Coordinate the release');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => mock.requests.filter((req) => req.method === 'PATCH' && req.path === '/bots/michi')).toEqual([
    expect.objectContaining({ body: { role: 'Coordinate the release', expectRevision: 7 } }),
  ]);
  await expect(dialog.getByRole('status')).toHaveText('Saved');
});
