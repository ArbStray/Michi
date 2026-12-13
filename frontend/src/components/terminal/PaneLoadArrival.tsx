import { useLayoutEffect, useRef, type ComponentProps, type RefObject } from 'react';
import { LoadingNote } from '../ui/Loading';

/** Read the note at removal, so an interrupted or still silent wait cannot start a fade. */
export function PaneLoadNote({ seen, ...props }: Omit<ComponentProps<typeof LoadingNote>, 'delayed'> & { seen: RefObject<boolean> }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = host.current;
    seen.current = false;
    return () => { seen.current = !!el?.querySelector('.ui-loading-note:not([data-delayed])'); };
  }, [seen, props.resetKey]);
  return <div ref={host} style={{ display: 'contents' }}><LoadingNote {...props} delayed /></div>;
}

export function usePaneLoadArrival(content: RefObject<HTMLElement | null>, loaded: boolean, fresh: boolean) {
  const seen = useRef(false);
  const alreadyLoaded = useRef(false);
  useLayoutEffect(() => {
    if (!loaded) return;
    if (fresh && seen.current && !alreadyLoaded.current) content.current?.classList.add('pane-content-arrived');
    alreadyLoaded.current = true;
    seen.current = false;
  }, [content, fresh, loaded]);
  return seen;
}
