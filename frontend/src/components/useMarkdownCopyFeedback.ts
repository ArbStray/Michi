import { useLayoutEffect, useRef, type MouseEvent } from 'react';
import { useCopyFeedback } from '../hooks/useCopyFeedback';

const REPEAT_COPY_WINDOW_MS = 150;

/** Keyboard activation and rapid repeat clicks settle the feedback in one frame. */
export function useMarkdownCopyFeedback() {
  const feedback = useCopyFeedback();
  const press = useRef({ at: -Infinity, instant: false });
  const previousWidthKey = useRef(feedback.result);
  const widthKey = press.current.instant ? previousWidthKey.current : feedback.result;
  useLayoutEffect(() => { previousWidthKey.current = widthKey; }, [widthKey]);
  return {
    result: feedback.result,
    status: feedback.status,
    widthKey,
    swapKey: press.current.instant && feedback.result !== 'idle' ? feedback.result : 'animated',
    copy(event: MouseEvent<HTMLButtonElement>, text: string) {
      const at = performance.now();
      press.current = { at, instant: event.detail === 0 || at - press.current.at < REPEAT_COPY_WINDOW_MS };
      return feedback.copy(text);
    },
  };
}
