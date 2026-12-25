/**
 * What a reader sees at the top of a transcript, kept so that a change of the
 * transcript's width can put it back. The transcript turns browser scroll
 * anchoring off (overflow-anchor: none), so nothing else holds the view when a
 * branch opening beside the pane, a neighbour closing or a resize rewraps the
 * text. One commit can also lay the pane out at its old width after its
 * single-pane cap is gone (a forced layout mid-commit, such as the focused
 * Branch button unmounting), and the shorter text clamps scrollTop.
 */
export interface ReadingPosition {
  /** The transcript's and its content column's widths when taken. */
  width: number;
  columnWidth: number;
  /** The first message drawn. */
  first: string | undefined;
  /** Read to the end: stays at the end. */
  atEnd: boolean;
  /** The innermost block at the top edge, and the message it is in. */
  block: HTMLElement | null;
  frame: HTMLElement | null;
  /** How far below the edge the block starts (px), less than 0 when it starts above it. */
  offset: number;
  /** How much of the block (0–1) is above the edge, when it starts above it. */
  share: number;
}

/** As close to the end as the transcript's follow mode counts as there. */
const END_SLACK = 24;
const BLOCK = 'p, li, pre, blockquote, h1, h2, h3, h4, h5, h6, tr, figure';

const columnWidthOf = (scroller: HTMLElement) => (scroller.firstElementChild as HTMLElement | null)?.offsetWidth ?? 0;

const firstMessageOf = (scroller: HTMLElement) => scroller.querySelector<HTMLElement>('[data-msg-id]')?.dataset.msgId;

/** A phone's open drawer makes the whole page inert: only what is off inside `frame` counts. */
function isDrawn(frame: HTMLElement, block: HTMLElement): boolean {
  const off = block.offsetHeight > 0 ? block.closest('[hidden], [inert], [data-leaving]') : block;
  return !off || !frame.contains(off);
}

/** The passages a message shows, in order: what a shut fold holds and what is leaving do not count. */
export const readingBlocks = (frame: HTMLElement) => Array.from(frame.querySelectorAll<HTMLElement>(BLOCK)).filter((block) => isDrawn(frame, block));

/** The first passage of `frame` still showing below `edge`. */
export function readingBlockAt(frame: HTMLElement, edge: number): HTMLElement | null {
  for (const block of Array.from(frame.querySelectorAll<HTMLElement>(BLOCK))) {
    if (block.getBoundingClientRect().bottom > edge && isDrawn(frame, block)) return block;
  }
  return null;
}

/** How a passage starts: enough to know it again in another element. */
export const passageStart = (block: HTMLElement) => (block.textContent ?? '').slice(0, 400).replace(/\s+/g, ' ').trim().slice(0, 120);

/**
 * The passage in the element that shows it now. A turn that ends folds its work
 * and draws its answer in new elements, with the same words. Of passages that
 * start alike it is the one as far from the end as it was: the part that was
 * taken away still holds the ones drawn with it.
 */
function drawnAgain(scroller: HTMLElement, { block, frame }: ReadingPosition): HTMLElement | null {
  if (!block || block.isConnected) return block;
  const start = passageStart(block);
  if (!start) return null;
  const alike = (root: HTMLElement) => readingBlocks(root).filter((other) => other.tagName === block.tagName && passageStart(other) === start);
  const before = alike(block.getRootNode() as HTMLElement);
  const now = alike(frame?.isConnected ? frame : scroller);
  const at = before.indexOf(block);
  return now.at(at < 0 ? -1 : Math.max(at - before.length, -now.length)) ?? null;
}

/** The first message frame still showing below `edge` (frames run top to bottom). */
function frameAt(frames: NodeListOf<HTMLElement>, edge: number): HTMLElement | null {
  let low = 0;
  let high = frames.length - 1;
  let found: HTMLElement | null = null;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (frames[mid].getBoundingClientRect().bottom > edge) {
      found = frames[mid];
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }
  return found;
}

/** Null while the transcript is not laid out (hidden): the last position stands. */
export function readReadingPosition(scroller: HTMLElement): ReadingPosition | null {
  const width = scroller.clientWidth;
  if (width === 0) return null;
  const columnWidth = columnWidthOf(scroller);
  const atEnd = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < END_SLACK;
  const position = { width, columnWidth, first: firstMessageOf(scroller), atEnd, block: null, frame: null, offset: 0, share: 0 };
  if (atEnd) return position;
  const view = scroller.getBoundingClientRect();
  const frame = frameAt(scroller.querySelectorAll<HTMLElement>('[data-msg-id]'), view.top);
  if (!frame) return position;
  let block = frame;
  let rect = frame.getBoundingClientRect();
  if (rect.top < view.top) {
    // A long answer across the edge: its paragraph there rewraps by itself.
    const column = (scroller.firstElementChild as HTMLElement | null)?.getBoundingClientRect();
    const hit = column ? document.elementFromPoint(column.left + column.width / 2, view.top + 1) : null;
    const under = hit && frame.contains(hit) ? hit.closest<HTMLElement>(BLOCK) : null;
    // Between two passages the reader is on the next one.
    const inner = under && frame.contains(under) ? under : readingBlockAt(frame, view.top + 1);
    if (inner) {
      block = inner;
      rect = inner.getBoundingClientRect();
    }
  }
  const offset = rect.top - view.top;
  return {
    ...position,
    block,
    frame,
    offset,
    share: offset < 0 && rect.height > 0 ? Math.min(1, -offset / rect.height) : 0,
  };
}

/** The passage was drawn again in another element since the position was taken. */
export const readingBlockRedrawn = (position: ReadingPosition | null) => !!position?.block && !position.block.isConnected;

/** Older messages were drawn above it since the position was taken. */
export const readingPagesAdded = (scroller: HTMLElement, position: ReadingPosition | null) => !!position && firstMessageOf(scroller) !== position.first;

/** The transcript or its column changed width since the position was taken. */
export function readingPositionStale(scroller: HTMLElement, position: ReadingPosition | null): boolean {
  if (!position || scroller.clientWidth === 0) return false;
  return scroller.clientWidth !== position.width || columnWidthOf(scroller) !== position.columnWidth;
}

/** How far scrollTop has to move for the reader to see what they saw when it was taken. */
export function readingPositionShift(scroller: HTMLElement, position: ReadingPosition): number {
  if (position.atEnd) return scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
  const block = drawnAgain(scroller, position);
  if (!block) return 0;
  const edge = scroller.getBoundingClientRect().top;
  const rect = block.getBoundingClientRect();
  // Only a new width rewraps the block; otherwise its lines are where they were in it.
  const wanted = position.share > 0 && readingPositionStale(scroller, position) ? edge - position.share * rect.height : edge + position.offset;
  return rect.top - wanted;
}
