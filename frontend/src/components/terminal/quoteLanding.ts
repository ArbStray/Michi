/**
 * Where a jumped-to passage's top lands, in px from the top of its pane's
 * viewport: centred when the passage fits in half the pane, otherwise a
 * quarter of the way down, so a passage taller than the pane still shows
 * where it starts.
 */
export function quoteLandingTop(passageHeight: number, paneHeight: number): number {
  return passageHeight <= paneHeight / 2 ? (paneHeight - passageHeight) / 2 : paneHeight / 4;
}

/** The marks of one passage in a rendered message: one per block it crosses (rehypeQuoteMarks), in reading order. */
export function quoteMarksIn(message: ParentNode, key: string): HTMLElement[] {
  return [...message.querySelectorAll<HTMLElement>(`[data-quote-keys~="${key.replace(/["\\]/g, '\\$&')}"]`)];
}
