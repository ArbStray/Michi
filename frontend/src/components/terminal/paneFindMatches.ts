import { useCallback, useEffect, useState, type RefObject } from 'react';

/** Bursts of transcript changes (a streaming reply) re-collect at most this often. */
const RECOLLECT_MS = 100;
const NO_MATCHES: Range[] = [];

/**
 * Every occurrence of `q` (already lowercased) in the messages under `root`,
 * in document order. Skipped, marked data-find-skip: a frame's own labels
 * (the speaker label, the time and usage row), which are not what was said,
 * and an agent's thoughts, which find does not search (owner 2026-12-14);
 * and text never shown on screen, where a hit would be counted but unseen.
 */
function collectFindRanges(root: Element, q: string): Range[] {
  const ranges: Range[] = [];
  for (const frame of Array.from(root.querySelectorAll('[data-msg-id]'))) {
    // A steered message inside its reply is read with the reply, in place.
    if (frame.parentElement?.closest('[data-msg-id]')) continue;
    const walker = document.createTreeWalker(frame, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
        const el = node as Element;
        // Never shown: a mermaid SVG's theme <style>, the MathML copy
        // rehype-katex renders beside the visible math, screen-reader labels.
        const unshown = el.localName === 'style' || el.classList.contains('katex-mathml') || el.classList.contains('sr-only');
        return unshown || el.hasAttribute('data-find-skip') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
      },
    });
    let textNode: Text | null;
    while ((textNode = walker.nextNode() as Text | null)) {
      const lower = textNode.data.toLowerCase();
      for (let found = lower.indexOf(q); found !== -1; found = lower.indexOf(q, found + q.length)) {
        const range = document.createRange();
        range.setStart(textNode, found);
        range.setEnd(textNode, found + q.length);
        ranges.push(range);
      }
    }
  }
  return ranges;
}

/**
 * The pane find's one match list for `query` in the transcript under
 * `rootRef`: what its counter counts, its highlight paints and Enter visits.
 * Re-collected as the transcript changes, so a streaming reply's new text
 * is found too. Hidden bodies of shut blocks that find mounted (findFolds)
 * are read like the rest. `recollect` reads the list again at once, for a
 * visit that has just opened one.
 */
export function usePaneFindMatches(rootRef: RefObject<HTMLElement | null>, query: string): [Range[], () => Range[]] {
  const [matches, setMatches] = useState<Range[]>(NO_MATCHES);
  const recollect = useCallback(() => {
    const root = rootRef.current;
    const q = query.trim().toLowerCase();
    const next = root && q ? collectFindRanges(root, q) : NO_MATCHES;
    setMatches(next);
    return next;
  }, [rootRef, query]);
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !query.trim()) {
      setMatches(NO_MATCHES);
      return;
    }
    recollect();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(() => {
      timer ??= setTimeout(() => {
        timer = undefined;
        recollect();
      }, RECOLLECT_MS);
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [rootRef, query, recollect]);
  return [matches, recollect];
}
