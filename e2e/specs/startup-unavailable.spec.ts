import { expect, test } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';

for (const width of [390, 1440]) {
  test(`startup connection failure offers Retry and recovers at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await installMockApi(page);
    await page.addInitScript(() => {
      // A returning install: the one-time local-storage migration already ran.
      localStorage.setItem('michi:migrated', '1');
      localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1 }));
    });
    let refused = true;
    // Only backend calls: Vite serves modules under /src/services/api/ too.
    await page.route(/^https?:\/\/[^/]+\/api\//, route => refused ? route.abort('connectionrefused') : route.fallback());
    await page.goto('/');
    await expect(page.getByText('Can’t reach Michi', { exact: true })).toBeVisible({ timeout: 15_000 });
    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeVisible();
    await page.getByText('Details', { exact: true }).click();
    await expect(page.locator('.ui-error-details pre')).toContainText('Failed to fetch');
    // The topbar Search exists on desktop; on a phone the drawer owns search.
    if (width === 1440) await expect(page.getByRole('button', { name: 'Search', exact: true })).toBeDisabled();
    await page.getByText('Details', { exact: true }).click();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: testInfo.outputPath(`${width === 390 ? 'm' : 'd'}-startup-unavailable.png`) });
    refused = false;
    await retry.click();
    await expect(page.getByText('Can’t reach Michi', { exact: true })).toHaveCount(0);
    if (width === 1440) await expect(page.getByRole('button', { name: 'Search', exact: true })).toBeEnabled();
    else await expect(page.getByRole('button', { name: 'Open sidebar', exact: true })).toBeVisible();
  });
}
