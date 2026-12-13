import React, { createContext, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotionConfig } from 'motion/react';
import { DUR, EASE, cssBezier } from '../../../motion/tokens';
import { isFresh } from '../../../motion/useFresh';
import { prefersReducedMotion } from '../../../hooks/useReducedMotion';
import type { Project } from '../../../state/chatTypes';

export const RAPID_INPUT_MS = 150;

type Place = { project: string; pinned: boolean };
const RowMotion = createContext({
  added: (_id: string): boolean => false,
  relocating: (_projectId?: string): boolean => false,
  moving: (_id: string) => {},
});
export const useSidebarRowMotion = () => useContext(RowMotion);

/** Compare the complete roster, so expanding, filtering and paging never introduce a fresh row. */
export function SidebarRowMotion({ projects, children }: { projects: readonly Project[]; children: React.ReactNode }) {
  const previous = useRef<Map<string, Place> | null>(null);
  const places = useMemo(() => {
    const map = new Map<string, Place>();
    for (const project of projects) {
      map.set(project.id, { project: project.id, pinned: !!project.pinnedAt });
      for (const tree of project.trees) map.set(tree.id, { project: project.id, pinned: !!tree.pinnedAt });
    }
    const committed = previous.current;
    if (committed?.size === map.size && Array.from(map).every(([id, place]) => {
      const old = committed.get(id);
      return old?.project === place.project && old.pinned === place.pinned;
    })) return committed;
    return map;
  }, [projects]);
  const reordered = useRef<string | null>(null);
  const lastWash = useRef(-Infinity);
  const root = useRef<HTMLDivElement>(null);
  const state = useMemo(() => {
    const movedRows = new Set<string>();
    const movedProjects = new Set<string>();
    for (const [id, next] of places) {
      const old = previous.current?.get(id);
      if (old && (old.project !== next.project || old.pinned !== next.pinned)) {
        movedRows.add(id);
        movedProjects.add(old.project);
        movedProjects.add(next.project);
      }
    }
    return {
      movedRows,
      added: (id: string) => previous.current !== null && !previous.current.has(id) && places.has(id),
      relocating: (projectId?: string) => previous.current !== places &&
        (projectId === undefined ? movedRows.size > 0 : movedProjects.has(projectId)),
      moving: (id: string) => { reordered.current = id; },
    };
  }, [places]);
  useLayoutEffect(() => {
    const moved = new Set(previous.current !== places ? state.movedRows : []);
    if (reordered.current) moved.add(reordered.current);
    previous.current = places;
    reordered.current = null;
    if (!moved.size) return;
    const now = performance.now();
    const animate = now - lastWash.current >= RAPID_INPUT_MS && !prefersReducedMotion();
    lastWash.current = now;
    for (const row of root.current?.querySelectorAll<HTMLElement>('[data-relocation-row]') ?? []) {
      if (!moved.has(row.dataset.relocationRow!)) continue;
      row.getAnimations?.().filter(animation => animation.id === 'sidebar-relocation').forEach(animation => animation.cancel());
      if (animate) row.animate?.([{ backgroundColor: 'color-mix(in srgb, var(--term-accent) 14%, transparent)' }, {}],
        { id: 'sidebar-relocation', duration: DUR.slow * 1000, easing: cssBezier(EASE.term) });
    }
  });
  return <RowMotion.Provider value={state}><div ref={root} style={{ display: 'contents' }}>{children}</div></RowMotion.Provider>;
}

export function GrowIn({ active, children }: { active: boolean; children: React.ReactNode }) {
  const reduced = useReducedMotionConfig();
  const [enter] = useState(active);
  const [grown, setGrown] = useState(false);
  if (!enter || reduced) return <>{children}</>;
  return <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }}
    transition={{ duration: DUR.enter, ease: EASE.out }} onAnimationComplete={() => setGrown(true)}
    style={grown ? undefined : { overflowX: 'visible', overflowY: 'clip' }}>
    {children}
  </motion.div>;
}

export function FreshSidebarRow({ id, createdAt, children }: { id: string; createdAt: number; children: React.ReactNode }) {
  const { added } = useSidebarRowMotion();
  return <GrowIn active={added(id) && isFresh(createdAt)}>{children}</GrowIn>;
}
