import { expect, test, type Page } from '@playwright/test';
import { bootWithWorkspace } from '../fixtures/mockApi';
import { installComposerModels } from '../fixtures/composerModels';
import { COMPOSER_EDITOR } from '../fixtures/shell';

async function open(page: Page) {
  await page.getByRole('button', { name: /^Model settings:/ }).click();
  const picker = page.getByRole('dialog', { name: 'Model settings' });
  await expect(picker).toBeVisible();
  return picker;
}

test('a model click keeps settings open; an effort click commits and returns to the draft', async ({ page }, testInfo) => {
  const { status, ensures } = await installComposerModels(page);
  await bootWithWorkspace(page, 'Model picker');
  const editor = page.locator(COMPOSER_EDITOR).first();
  await editor.fill('Keep this draft');
  const picker = await open(page);
  await expect(picker.getByRole('searchbox')).toBeFocused();
  await picker.getByRole('menuitemradio', { name: 'GPT-5.3 Codex', exact: true }).click();
  await expect(picker).toBeVisible();
  await expect.poll(() => status.model).toBe('gpt-5.3-codex');
  await expect(picker.getByRole('menuitemradio', { name: 'GPT-5.3 Codex', exact: true })).toHaveAttribute('aria-checked', 'true');
  await expect(picker.locator('.composer-picker-skeletons')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  await picker.evaluate(async element => {
    await Promise.all(element.getAnimations({ subtree: true }).filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})));
  });
  await picker.screenshot({ path: testInfo.outputPath('desktop-picker.png') });
  await picker.getByRole('menuitemradio', { name: 'High', exact: true }).click();
  await expect(picker).toBeHidden();
  await expect.poll(() => status.reasoning).toBe('high');
  await expect(editor).toHaveText('Keep this draft');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect.poll(() => ensures.length).toBe(1);
});

test('search, arrows and Enter operate only on visible models', async ({ page }) => {
  const { status } = await installComposerModels(page);
  await bootWithWorkspace(page, 'Keyboard models');
  const picker = await open(page), input = picker.getByRole('searchbox');
  await input.fill('Limited model');
  await input.press('Enter');
  await expect.poll(() => status.model).toBe('limited');
  await expect(picker).toBeVisible();
  await input.press('ArrowRight');
  await input.press('Enter');
  await expect(picker).toBeHidden();
  await expect.poll(() => status.reasoning).toBe('high');
  const again = await open(page);
  await again.getByRole('searchbox').fill('no-such-model');
  await expect(again.getByText('No matching models')).toBeVisible();
  await again.getByRole('searchbox').press('Enter');
  expect(status.model).toBe('limited');
});

test('favorites survive reopening and a new pin does not move open shortcuts', async ({ page }) => {
  await installComposerModels(page);
  await bootWithWorkspace(page, 'Favorite models');
  let picker = await open(page);
  await picker.getByRole('button', { name: 'Pin GPT-5.3 Codex', exact: true }).click();
  await expect(picker.getByRole('button', { name: 'Unpin GPT-5.3 Codex', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  picker = await open(page);
  const favorites = picker.locator('[data-group="favorites"]');
  await expect(favorites.getByRole('menuitemradio', { name: 'GPT-5.3 Codex', exact: true })).toBeVisible();
  await expect(favorites.getByText('⌘1')).toBeVisible();
  await picker.getByRole('button', { name: 'Pin GPT-5.4', exact: true }).click();
  await expect(favorites.getByRole('menuitemradio')).toHaveCount(1);
  await picker.getByRole('searchbox').press('Meta+1');
  await expect(picker).toBeVisible();
  await expect(favorites.getByRole('menuitemradio')).toHaveAttribute('aria-checked', 'true');
});

test('selecting another runtime applies that model and its nearest effort without closing', async ({ page }) => {
  const { status } = await installComposerModels(page);
  await bootWithWorkspace(page, 'Runtime groups');
  const picker = await open(page);
  await picker.getByRole('button', { name: 'Claude', exact: true }).click();
  await picker.getByRole('menuitemradio', { name: 'Claude Sonnet 4.6', exact: true }).click();
  await expect.poll(() => status.runtime).toBe('claude');
  await expect.poll(() => status.model).toBe('claude-sonnet-4-6');
  await expect(picker).toBeVisible();
  await picker.getByRole('menuitemradio', { name: 'High', exact: true }).click();
  await expect(picker).toBeHidden();
});

test('Pi provider groups are configured providers; large catalogs remain searchable', async ({ page }) => {
  await installComposerModels(page);
  await bootWithWorkspace(page, 'Provider groups');
  const picker = await open(page);
  const router = picker.locator('section').filter({ has: page.getByText('OpenRouter · Pi', { exact: true }) });
  await expect(router.getByRole('menuitemradio')).toHaveCount(5);
  await picker.getByRole('searchbox').fill('Provider Model 11');
  await expect(router.getByRole('menuitemradio', { name: 'Provider Model 11', exact: true })).toBeVisible();
});

test('saving errors keep the model list available for another choice', async ({ page }) => {
  await installComposerModels(page, { failSave: true });
  await bootWithWorkspace(page, 'Retry models');
  const picker = await open(page);
  await picker.getByRole('menuitemradio', { name: 'GPT-5.3 Codex', exact: true }).click();
  await expect(picker.getByRole('alert')).toContainText('could not be saved');
  await expect(picker).toBeVisible();
  await picker.getByRole('menuitemradio', { name: 'GPT-5.3 Codex', exact: true }).click();
  await expect(picker.getByRole('menuitemradio', { name: 'GPT-5.3 Codex', exact: true })).toHaveAttribute('aria-checked', 'true');
});
