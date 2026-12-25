import type { Page } from '@playwright/test';

/**
 * An approval's buttons answer a moment after they take their place
 * (frontend/src/components/terminal/approvalArm.ts, 400ms). A person spends
 * that reading the request; a test waits it out before it clicks.
 */
export const approvalArmed = (page: Page) => page.waitForTimeout(450);
