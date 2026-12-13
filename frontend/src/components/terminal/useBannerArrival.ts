import { useState } from 'react';

/** A warning already present on mount is settled. A later showing fades once. */
export function useBannerArrival(visible: boolean) {
  const [previous, setPrevious] = useState(visible);
  const [arriving, setArriving] = useState(false);
  if (previous !== visible) {
    setPrevious(visible);
    setArriving(visible);
  }
  return arriving ? '' : undefined;
}
