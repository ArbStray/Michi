import { expect, type Locator } from '@playwright/test';

/** The scrubber must never add a horizontal scroll range to its conversation. */
export async function expectTranscriptWithinPane(pane: Locator) {
  await expect.poll(() => pane.evaluate((element) => {
    return {
      horizontalOverflow: Math.max(0, element.scrollWidth - element.clientWidth),
      scrollLeft: element.scrollLeft,
    };
  })).toEqual({ horizontalOverflow: 0, scrollLeft: 0 });
}
