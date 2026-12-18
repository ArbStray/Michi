/**
 * The block a passage sits in, for the card that opens from it: the top-level
 * Markdown block of its message (a paragraph, a table row), a paragraph
 * together with the list it leads into, and in a list the top-level item, so
 * a long list keeps the card by its passage. The card goes beside the block,
 * so it covers none of it. Null when the passage is not in Markdown.
 */
export function passageBlock(passage: HTMLElement): HTMLElement[] | null {
  const root = passage.closest('.prose');
  if (!root) return null;
  let top: HTMLElement = passage;
  let item: HTMLElement | null = null;
  while (top.parentElement && top.parentElement !== root) {
    item = top;
    top = top.parentElement;
  }
  if (top.parentElement !== root || top === passage) return null;
  if (top.tagName === 'UL' || top.tagName === 'OL') return item?.tagName === 'LI' ? [item] : [top];
  if (top.tagName === 'TABLE') {
    const row = passage.closest('tr');
    return row instanceof HTMLElement && top.contains(row) ? [row] : [top];
  }
  if (top.tagName !== 'P') return [top];
  // A streamed message renders each block in its own `.prose.contents` root.
  const next = top.nextElementSibling
    ?? (root.classList.contains('contents') ? root.nextElementSibling?.firstElementChild ?? null : null);
  return next instanceof HTMLElement && (next.tagName === 'UL' || next.tagName === 'OL') ? [top, next] : [top];
}

/** The box around a block's elements; null when nothing in it has a box. */
export function blockRect(elements: readonly HTMLElement[]): DOMRect | null {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const element of elements) {
    const r = element.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    left = Math.min(left, r.left);
    top = Math.min(top, r.top);
    right = Math.max(right, r.right);
    bottom = Math.max(bottom, r.bottom);
  }
  return left === Infinity ? null : new DOMRect(left, top, right - left, bottom - top);
}
