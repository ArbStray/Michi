import { useRef, useState } from 'react';

/** Settings endpoints return the whole record. Save patches in click order while
 * each control shows only its own outstanding request. */
export function useSettingsSave() {
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const tail = useRef<Promise<void> | null>(null);
  function save(field: string, write: () => Promise<void>) {
    setPending(previous => new Set(previous).add(field));
    const request = tail.current ? tail.current.then(write, write) : write();
    tail.current = request;
    return request.finally(() => {
      if (tail.current === request) tail.current = null;
      setPending(previous => { const next = new Set(previous); next.delete(field); return next; });
    });
  }
  return { pending, save };
}
