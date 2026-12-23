import type React from 'react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * What the user is asked to allow, word for word: a command, or a request's
 * own text. It scrolls inside its box, and the box's bottom edge fades while
 * more of it is below (`data-more`, index.css), so a long one never reads as
 * whole when it is not.
 */
export function CommandDetail({ className, style, children }: { className: string; style?: React.CSSProperties; children: string }) {
  const ref = useRef<HTMLPreElement>(null);
  const [more, setMore] = useState(false);
  const measure = useCallback(() => {
    const el = ref.current;
    if (el) setMore(el.scrollTop + el.clientHeight < el.scrollHeight - 1);
  }, []);
  useLayoutEffect(measure, [measure, children]);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure]);
  return <pre ref={ref} className={className} style={style} data-more={more ? 'down' : undefined} onScroll={measure}>{children}</pre>;
}
