import { expect, type Locator } from '@playwright/test';

/**
 * A decision button's size (Button size="decision", .ui-btn--decision):
 * 32px tall with 13px text with a mouse, 40px on touch (ST-21). The same on
 * every surface that asks: a card, an approval, a notice, a toast.
 */
export async function expectDecisionSize(buttons: Locator, touch = false): Promise<void> {
  await expect(buttons.first()).toBeVisible();
  const all = await buttons.all();
  for (const button of all) {
    const { height, fontSize, label } = await button.evaluate((el) => ({
      height: el.getBoundingClientRect().height,
      fontSize: getComputedStyle(el).fontSize,
      label: (el.getAttribute('aria-label') ?? el.textContent ?? '').trim(),
    }));
    expect(height, label).toBeGreaterThanOrEqual(touch ? 40 : 32);
    if (!touch) expect(fontSize, label).toBe('13px');
  }
}
