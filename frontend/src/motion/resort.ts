import { useRef } from 'react';
import type { Transition } from 'motion/react';
import { DUR, EASE } from './tokens';

/**
 * A live list the system re-sorts (a thread starts or stops streaming, a send
 * or reply moves it to the top of its workspace): its rows glide to their new
 * places with `layout="position"`, and only when the visible order changes
 * (`layoutDependency`), so streaming chunks that re-render the list every
 * frame never make motion measure a row (MO-17). Position only: a row that
 * also changed height snaps to it. Under the pointer the list re-sorts at
 * once, so nothing slides under the cursor (MO-02, TR-28); under reduced
 * motion MotionConfig drops layout moves and rows land at once (MO-15).
 */
export const RESORT_MOVE: Transition = { layout: { duration: DUR.move, ease: EASE.drawer } };
export const RESORT_INSTANT: Transition = { layout: { duration: 0 } };
/** Stands in for the order while the pointer is over the list: an unchanged
 *  layoutDependency means motion does not even measure. */
export const RESORT_FROZEN = 'pointer-over';

export interface ResortMotion {
  /** `layoutDependency` for every row: the visible order, or RESORT_FROZEN while the pointer is over the list. */
  dependency: string;
  /** `transition` for every row. */
  transition: Transition;
  /** Spread on the list element, which the pointer is "over" between these two events. */
  listProps: { onPointerEnter: () => void; onPointerLeave: () => void };
}

/**
 * The re-sort motion of one list from its visible `order` (a string that
 * changes only when rows are added, removed or reordered). `frozen` makes this
 * render re-sort at once as well: a change the user made (a sort column, a
 * filter) re-renders in one frame (TR-28). Hovering is kept in a ref, not
 * state: it must not re-render (and re-measure) every row; it is read on the
 * render that re-sorts, which is all that needs it.
 */
export function useResortMotion(order: string, frozen = false): ResortMotion {
  const pointerOverRef = useRef(false);
  const listProps = useRef({
    onPointerEnter: () => { pointerOverRef.current = true; },
    onPointerLeave: () => { pointerOverRef.current = false; },
  }).current;
  const instant = frozen || pointerOverRef.current;
  return {
    dependency: instant ? RESORT_FROZEN : order,
    transition: instant ? RESORT_INSTANT : RESORT_MOVE,
    listProps,
  };
}
