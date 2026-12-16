/**
 * Where the pointer and the focus are in a document, written as attributes so
 * michiPage.css never asks `:has(.michi-doc-block:hover)`: Chromium answers
 * that by restyling the whole container on every move between the blocks
 * inside it (designScans PF-02).
 *
 * - `data-pointer` on the innermost block under the pointer;
 * - `data-pointer-elsewhere` on each block that holds focus while the pointer
 *   is on a block outside it;
 * - `data-lit` on each slot that is hovered or holds focus and holds no
 *   other such slot.
 *
 * A move from one block to the next changes only the blocks it enters and
 * leaves: an attribute on the document would restyle every block's chrome.
 *
 * A finger leaves no pointer behind, but the browser keeps `:hover` on the
 * last block tapped, so a touch keeps its marks until the next one lands.
 */
const BLOCK = '.michi-doc-block';
const SLOT = '.michi-doc-slot';
const tracked = new WeakMap<HTMLElement, { users: number; stop: () => void }>();

/**
 * Track the document around `inside` while the caller is mounted. Every
 * block list calls it (NativePageDocument); the lists of one document (Home's
 * segments) share one tracker, which stops with the last of them.
 */
export function attachDocPointer(inside: Element | null): () => void {
  const doc = inside?.closest<HTMLElement>('.michi-doc');
  if (!doc) return () => {};
  const entry = tracked.get(doc) ?? { users: 0, stop: trackDocPointer(doc) };
  entry.users += 1;
  tracked.set(doc, entry);
  let attached = true;
  return () => {
    if (!attached) return;
    attached = false;
    entry.users -= 1;
    if (entry.users > 0) return;
    entry.stop();
    tracked.delete(doc);
  };
}

export function trackDocPointer(doc: HTMLElement): () => void {
  let block: Element | null = null;
  let pointerSlot: Element | null = null;
  let focusSlot: Element | null = null;
  let focused: Element | null = null;
  let lit: Element[] = [];
  let elsewhere: Element[] = [];
  const within = (node: EventTarget | null, selector: string) => {
    const found = node instanceof Element ? node.closest(selector) : null;
    return found && doc.contains(found) ? found : null;
  };
  const setElsewhere = () => {
    const next: Element[] = [];
    for (let at = block && focused?.isConnected ? within(focused, BLOCK) : null; at; at = within(at.parentElement, BLOCK)) {
      if (!at.contains(block)) next.push(at);
    }
    for (const el of elsewhere) if (!next.includes(el)) el.removeAttribute('data-pointer-elsewhere');
    for (const el of next) el.setAttribute('data-pointer-elsewhere', '');
    elsewhere = next;
  };
  const setBlock = (next: Element | null) => {
    if (next === block) return;
    block?.removeAttribute('data-pointer');
    next?.setAttribute('data-pointer', '');
    block = next;
    setElsewhere();
  };
  const setSlots = () => {
    const held = [...new Set([pointerSlot, focusSlot])].filter((slot): slot is Element => slot !== null);
    const next = held.filter((slot) => !held.some((other) => other !== slot && slot.contains(other)));
    for (const slot of lit) if (!next.includes(slot)) slot.removeAttribute('data-lit');
    for (const slot of next) slot.setAttribute('data-lit', '');
    lit = next;
  };
  const over = (event: PointerEvent) => {
    setBlock(within(event.target, BLOCK));
    pointerSlot = within(event.target, SLOT);
    setSlots();
  };
  const leave = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return;
    setBlock(null);
    pointerSlot = null;
    setSlots();
  };
  const focusIn = (event: FocusEvent) => {
    focused = event.target instanceof Element ? event.target : null;
    focusSlot = within(event.target, SLOT);
    setSlots();
    setElsewhere();
  };
  const focusOut = (event: FocusEvent) => {
    if (event.relatedTarget instanceof Node && doc.contains(event.relatedTarget)) return;
    focused = null;
    focusSlot = null;
    setSlots();
    setElsewhere();
  };
  doc.addEventListener('pointerover', over, { passive: true });
  doc.addEventListener('pointerleave', leave, { passive: true });
  doc.addEventListener('focusin', focusIn);
  doc.addEventListener('focusout', focusOut);
  return () => {
    doc.removeEventListener('pointerover', over);
    doc.removeEventListener('pointerleave', leave);
    doc.removeEventListener('focusin', focusIn);
    doc.removeEventListener('focusout', focusOut);
    focused = null;
    setBlock(null);
    pointerSlot = null;
    focusSlot = null;
    setSlots();
  };
}
