import { expect, test } from '@playwright/test';
import { bootWithWorkspace } from '../fixtures/mockApi';
import { installComposerModels } from '../fixtures/composerModels';
import { COMPOSER_EDITOR } from '../fixtures/shell';

// A phone keeps the model picker of before 2026-12-21 (PhoneModelPicker.tsx): a
// summary of runtime, provider and model, each opening its own list.
const PHONE = { width: 390, height: 844 };

test('stays inside a narrow viewport and supports reduced motion', async ({ page }, testInfo) => {
  await page.setViewportSize(PHONE);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await installComposerModels(page);
  await bootWithWorkspace(page);
  // Home's composer stays open on a phone; its toolbar is visible at rest.
  await page.locator(COMPOSER_EDITOR).first().click();
  const trigger = page.getByRole('button', { name: /^Model settings:/ });
  await trigger.click();
  const picker = page.getByRole('dialog', { name: 'Model settings' });
  // Catalog hydration can reveal effort and reposition the popover. Compare
  // both rows in one layout snapshot rather than across that transition.
  await expect.poll(() => picker.evaluate((surface) => {
    const runtimeBox = surface.querySelector('[data-picker-page="runtime"]')!.getBoundingClientRect();
    const modelBox = surface.querySelector('[data-picker-page="model"]')!.getBoundingClientRect();
    return runtimeBox.bottom - modelBox.top;
  })).toBeLessThanOrEqual(0);
  const box = await picker.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(8);
  expect(box!.x + box!.width).toBeLessThanOrEqual(382);
  expect(box!.y).toBeGreaterThanOrEqual(8);
  expect(box!.y + box!.height).toBeLessThanOrEqual(836);
  const send = await page.getByRole('button', { name: 'Send (Enter)', exact: true }).boundingBox();
  expect(send!.x + send!.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath('composer-model-picker-mobile.png'), fullPage: true });
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
});

test('shows two-line runtime, provider and model summaries', async ({ page }, testInfo) => {
  await page.setViewportSize(PHONE);
  await installComposerModels(page);
  await bootWithWorkspace(page);
  await page.locator(COMPOSER_EDITOR).first().click();
  await page.getByRole('button', { name: /^Model settings:/ }).click();
  const picker = page.getByRole('dialog', { name: 'Model settings' });
  await picker.getByRole('button', { name: /Select runtime:/ }).click();
  await picker.getByRole('menuitemradio', { name: 'Pi', exact: true }).click();
  const rows = picker.locator('[data-picker-page]');
  await expect(rows).toHaveCount(3);
  expect(await rows.evaluateAll((elements) => elements.map((element) => element.getAttribute('data-picker-page')))).toEqual(['runtime', 'provider', 'model']);
  for (const row of await rows.all()) {
    const caption = await row.locator('.phone-picker-caption').boundingBox();
    const value = await row.locator('.phone-picker-value').boundingBox();
    expect(caption!.y + caption!.height).toBeLessThan(value!.y);
    expect(caption!.x).toBe(value!.x);
  }
  const content = picker.locator('.phone-picker-content');
  expect(await content.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
  const box = await picker.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(8);
  expect(box!.x + box!.width).toBeLessThanOrEqual(PHONE.width - 8);
  expect(box!.y).toBeGreaterThanOrEqual(8);
  expect(box!.y + box!.height).toBeLessThanOrEqual(PHONE.height - 8);
  await picker.screenshot({ path: testInfo.outputPath('pi-overview.png') });
  await page.screenshot({ path: testInfo.outputPath('pi-overview-page.png'), fullPage: true });
  await picker.getByRole('button', { name: /Select model:/ }).click();
  const back = picker.getByRole('button', { name: 'Back to model settings' });
  // A phone's keyboard would cover the list it filters: no search, the list scrolls under Back.
  await expect(picker.getByRole('searchbox')).toHaveCount(0);
  await picker.getByRole('menuitemradio').last().scrollIntoViewIfNeeded();
  await expect(back).toBeInViewport();
  await picker.screenshot({ path: testInfo.outputPath('pi-models.png') });
  await back.click();
  await expect(picker.getByRole('button', { name: /Select model:/ })).toBeFocused();
});
