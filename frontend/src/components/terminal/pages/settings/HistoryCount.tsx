import { useLayoutEffect, useRef } from 'react';
import { lastInputWasKeyboard } from '../../../../lib/inputModality';
import { RollingCount } from '../../RollingCount';

import { SETTINGS_REPEAT_WINDOW_MS } from './settingsPhone';

/** A removal can add items to another bucket (Archived → Trash). A read
 * that fills a bucket and rapid successive changes land settled. */
export function HistoryCount({ value, population = value, transferredFrom = 0 }: { value: number; population?: number; transferredFrom?: number }) {
  const previous = useRef({ value, population, transferredFrom, changedAt: -Infinity, key: 0 });
  const last = previous.current;
  const changed = last.value !== value;
  const now = changed ? performance.now() : last.changedAt;
  const roll = (population < last.population || transferredFrom < last.transferredFrom) && !lastInputWasKeyboard()
    && now - last.changedAt >= SETTINGS_REPEAT_WINDOW_MS;
  const key = changed && !roll ? last.key + 1 : last.key;
  useLayoutEffect(() => {
    previous.current = { value, population, transferredFrom, changedAt: changed ? now : last.changedAt, key };
  });
  return <RollingCount key={key} value={value} />;
}
