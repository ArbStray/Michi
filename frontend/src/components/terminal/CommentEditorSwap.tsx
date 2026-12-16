import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { AnimatePresence, motion, useIsPresent } from 'motion/react';
import { lastInputWasKeyboard } from '../../lib/inputModality';
import { useStillLayer } from '../../motion/reducedMotion';
import { DUR, EASE } from '../../motion/tokens';

const RAPID_EDIT_MS = 150;

function EditorLayer({ children }: { children: ReactNode }) {
  const present = useIsPresent();
  const still = useStillLayer(present);
  return <motion.div className="comment-editor-layer" inert={!present} aria-hidden={!present || undefined} style={still?.style}
    initial={still ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0, transition: { duration: DUR.collapse, ease: EASE.out } }}
    exit={still ? still.exit : { opacity: 0, y: -4, transition: { duration: DUR.dismiss, ease: EASE.out, opacity: { duration: DUR.dismiss, ease: 'linear' } } }}>
    {children}
  </motion.div>;
}

export function CommentEditorSwap({ editing, children }: { editing: boolean; children: ReactNode }) {
  const previous = useRef({ editing, at: -Infinity, generation: 0 });
  const changed = editing !== previous.current.editing;
  const instant = changed && (lastInputWasKeyboard() || performance.now() - previous.current.at < RAPID_EDIT_MS);
  const generation = previous.current.generation + Number(instant);
  useLayoutEffect(() => {
    if (changed) previous.current = { editing, at: performance.now(), generation };
  }, [changed, editing, generation]);
  return <div className="comment-editor-swap"><AnimatePresence key={generation} initial={false}>
    <EditorLayer key={String(editing)}>{children}</EditorLayer>
  </AnimatePresence></div>;
}
