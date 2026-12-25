import { usePaneChromeChange } from './usePaneChromeChange';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { LabelSwap } from './agentBlockMotion';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useIsPresent } from 'motion/react';
import { shallowArrayEqual, useStructuralSelector } from '../../state/chatStore';
import { paneTitle, paneTitlePhase } from '../../state/paneLabels';
import type { ProjectEdge } from '../../state/chatTypes';
import { DUR, EASE, TRANSITION } from '../../motion/tokens';
import { isFreshBranch } from './branchMotion';
import { Dot } from './primitives';
import { BranchIcon } from './icons';
import './paneArrivals.css';

const MAX_TABS = 3;
const TAB_ENTER = { duration: DUR.expand, ease: EASE.out };

/**
 * Branches started in the background that opened off screen, oldest first.
 * One leaves the list once it is focused, closed or scrolled into view;
 * `recheck` re-reads the view after the strip scrolls.
 */
export function usePaneArrivals({ scope, panes, focusedPane, edges, enabled, isOnScreen }: {
  scope: string;
  panes: readonly string[];
  focusedPane: string | null;
  edges: readonly ProjectEdge[] | undefined;
  enabled: boolean;
  isOnScreen: (id: string) => boolean;
}) {
  const [arrivals, setArrivals] = useState<string[]>([]);
  const onScreen = useRef(isOnScreen);
  onScreen.current = isOnScreen;
  const previous = useRef({ scope, panes });

  useLayoutEffect(() => {
    const prior = previous.current;
    previous.current = { scope, panes };
    if (!enabled || prior.scope !== scope) {
      setArrivals(current => (current.length ? [] : current));
      return;
    }
    const added = panes.filter(id => !prior.panes.includes(id) && id !== focusedPane
      && isFreshBranch(edges, id) && !onScreen.current(id));
    setArrivals(current => {
      const next = [...current.filter(id => panes.includes(id) && id !== focusedPane), ...added];
      return shallowArrayEqual(next, current) ? current : next;
    });
  }, [scope, panes, focusedPane, edges, enabled]);

  const recheck = useCallback(() => {
    setArrivals(current => {
      const next = current.filter(id => !onScreen.current(id));
      return next.length === current.length ? current : next;
    });
  }, []);

  return { arrivals, recheck };
}

/**
 * One card on the strip's right edge, where the new panes are, in the shell
 * notices' edge card: their head of icon, title and count, then a row each.
 */
export function PaneArrivalTabs({ ids, onOpen }: { ids: readonly string[]; onOpen: (id: string) => void }) {
  const previous = useRef(ids);
  useLayoutEffect(() => { previous.current = ids; }, [ids]);
  return (
    <div className="pane-arrivals" role="group" aria-label="New branches">
      <AnimatePresence initial={false}>
        {ids.length > 0 && <ArrivalList key="list" ids={ids} previous={previous.current} onOpen={onOpen} />}
      </AnimatePresence>
    </div>
  );
}

function ArrivalList({ ids, previous, onOpen }: {
  ids: readonly string[]; previous: readonly string[]; onOpen: (id: string) => void;
}) {
  const present = useIsPresent();
  const reduced = useReducedMotion();
  const shown = ids.slice(0, MAX_TABS);
  const hidden = ids.slice(MAX_TABS);
  const titles = useStructuralSelector(nodes => shown.map(id => paneTitle(nodes[id], undefined) || 'Untitled'), shallowArrayEqual);
  const phases = useStructuralSelector(nodes => shown.map(id => paneTitlePhase(nodes[id])), shallowArrayEqual);
  const statuses = useStructuralSelector(nodes => shown.map(id => nodes[id]?.status === 'error' ? 'error'
    : nodes[id]?.status === 'streaming' && !nodes[id]?.visibleResponseComplete ? 'streaming' : 'idle'), shallowArrayEqual);
  return (
    <motion.div className="pane-arrivals__list" inert={!present} aria-hidden={!present || undefined}
      initial={{ opacity: 0, x: reduced ? 0 : '100%' }}
      animate={{ opacity: 1, x: 0, transition: TAB_ENTER }}
      exit={{ opacity: 0, x: reduced ? 0 : '100%', transition: TRANSITION.exit }}>
      <div className="shell-notice-head" aria-hidden>
        <span className="shell-notice-icon-mark pane-arrivals__mark"><BranchIcon /></span>
        <span className="shell-notice-title">{ids.length === 1 ? 'New branch' : 'New branches'}</span>
        {ids.length > 1 && <span className="shell-notice-count pane-arrivals__count">{ids.length}</span>}
      </div>
      <div className="pane-arrivals__rows">
        {shown.map((id, index) => (
          <ArrivalRow key={id} fresh={!previous.includes(id)} title={titles[index]} phase={phases[index]}
            status={statuses[index]} onOpen={() => onOpen(id)} />
        ))}
        {hidden.length > 0 && (
          <button type="button" className="pane-arrival pane-arrival--more"
            aria-label={`${hidden.length} more new branch${hidden.length === 1 ? '' : 'es'}`}
            onClick={() => onOpen(hidden[0])}>+{hidden.length} more</button>
        )}
      </div>
    </motion.div>
  );
}

function ArrivalRow({ fresh, title, phase, status, onOpen }: {
  fresh: boolean; title: string; phase: string; status: string; onOpen: () => void;
}) {
  const change = usePaneChromeChange(status);
  const [arrived] = useState(fresh);
  const reduced = useReducedMotion();
  return (
    <motion.div initial={arrived ? { opacity: 0, height: reduced ? 'auto' : 0 } : false}
      animate={{ opacity: 1, height: 'auto' }} transition={{ duration: DUR.collapse, ease: EASE.out }} style={{ overflow: 'clip' }}>
      <button type="button" className="pane-arrival" title={title} onClick={onOpen}>
        <Dot color={status === 'error' ? 'var(--term-danger)' : status === 'streaming' ? 'var(--term-run)' : 'var(--term-muted)'} pulse={status === 'streaming'} />
        <span className="pane-arrival__title"><LabelSwap k={phase} layerStyle={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{title}</LabelSwap></span>
        <LabelSwap key={change.key} k={status}>
          {status !== 'idle' && <span className={`pane-arrival__status${status === 'error' ? ' pane-arrival__status--error' : ''}`}>{status === 'error' ? 'error' : 'working'}</span>}
        </LabelSwap>
      </button>
    </motion.div>
  );
}
