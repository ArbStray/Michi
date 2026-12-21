import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';
import { openSettings } from '../fixtures/shell';

for (const width of [1440, 390]) {
  test(`public Settings hides internal usage reporting at ${width}px`, async ({ page }) => {
    let telemetryRequests = 0;
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await installMockApi(page, { custom: async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/usage-telemetry') telemetryRequests++;
      if (path === '/api/prefs' && route.request().method() === 'GET') {
        await route.fulfill({ json: { prefs: { onboardingCompletedAt: 1, reduceMotion: true } } });
        return true;
      }
      return false;
    } });
    await bootWithWorkspace(page, 'Public settings');
    const settings = await openSettings(page, 'Appearance');
    if (width === 390) {
      await page.getByRole('dialog', { name: 'Settings', exact: true }).locator('.ui-overlay-header').getByRole('button', { name: 'Back', exact: true }).click();
    }
    const nav = settings.getByRole('navigation', { name: 'Settings sections' });
    await expect(nav).toBeVisible();
    await expect(nav.getByRole('button', { name: 'Usage reporting', exact: true })).toHaveCount(0);
    await expect(nav.getByRole('button', { name: 'Time', exact: true })).toBeVisible();
    if (width === 1440) {
      const search = settings.getByRole('searchbox', { name: 'Search settings' });
      await search.fill('telemetry');
      await expect(settings.getByRole('status')).toHaveText('No settings match “telemetry”.');
      await search.fill('');
    }
    await page.evaluate(() => document.fonts.ready);
    const evidence = resolve('.artifacts/public-settings');
    mkdirSync(evidence, { recursive: true });
    await page.screenshot({ path: resolve(evidence, width === 1440 ? 'D-settings.png' : 'M-settings.png') });
    if (width === 390) {
      await nav.getByRole('button', { name: 'Time', exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: resolve(evidence, 'M-settings-data.png') });
    }
    expect(telemetryRequests).toBe(0);
  });
}
