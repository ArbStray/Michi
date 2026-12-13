import { useLayoutEffect, useRef } from 'react';

/** Only something shown after its host mounted gets an opacity entrance. */
export function useFadeOnShow(show: boolean) {
  const wasAbsent = useRef(!show);
  useLayoutEffect(() => { if (!show) wasAbsent.current = true; }, [show]);
  return show && wasAbsent.current ? '' : undefined;
}

/** The last committed list distinguishes a posted item from the first snapshot. */
export function usePreviousIds(items: readonly { id: string }[] | null) {
  const previous = useRef<ReadonlySet<string> | null>(null);
  useLayoutEffect(() => {
    previous.current = items ? new Set(items.map(item => item.id)) : null;
  }, [items]);
  return previous.current;
}
