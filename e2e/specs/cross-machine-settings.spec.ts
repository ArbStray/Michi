import { expect, test } from '@playwright/test';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';
import { leaveSettings, openSettings } from '../fixtures/shell';

for (const phone of [false, true]) {
  test.describe(phone ? 'phone' : 'desktop', () => {
    test.use({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, isMobile: phone, hasTouch: phone });
    test('cross-machine approval starts off and can be enabled in Machines', async ({ page }, info) => {
      let requireApproval = false;
      await installMockApi(page, { custom: async route => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (path === '/api/cross-machine-settings') {
          if (request.method() === 'PATCH') requireApproval = request.postDataJSON().requireApproval;
          await route.fulfill({ json: { requireApproval } });
          return true;
        }
        if (path === '/api/prefs' && request.method() === 'GET') {
          await route.fulfill({ json: { prefs: { onboardingCompletedAt: 1, reduceMotion: true } } });
          return true;
        }
        return false;
      } });
      await bootWithWorkspace(page, 'Cross-machine settings');
      await openSettings(page, 'Machines');
      const toggle = page.getByRole('switch', { name: 'Ask before other machines start tasks' });
      await expect(toggle).toHaveAttribute('aria-checked', 'false');
      await toggle.scrollIntoViewIfNeeded();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: info.outputPath(phone ? 'm-requests-off.png' : 'd-requests-off.png') });
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-checked', 'true');
      await leaveSettings(page);
      await openSettings(page, 'Machines');
      await expect(toggle).toHaveAttribute('aria-checked', 'true');
      await toggle.scrollIntoViewIfNeeded();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: info.outputPath(phone ? 'm-requests-on.png' : 'd-requests-on.png') });
      const bounds = await toggle.boundingBox();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(phone ? 390 : 1440);
      await info.attach('surface', { body: JSON.stringify({ surface: 'Settings > Machines', state: 'approval enabled', sourceFiles: ['CrossMachineSettings.tsx', 'ConnectionsPane.tsx'] }), contentType: 'application/json' });
    });
  });
}
