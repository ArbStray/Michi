import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { useMarkdownCopyFeedback } from './useMarkdownCopyFeedback';
import { cachedMarkdownDrawing, drawMarkdownDiagram, markdownDrawingKey } from '../lib/mermaidDiagram';
import { leaveOverlaysEvent } from '../state/appEvents';
import { CheckIcon, CopyIcon, MaximizeIcon } from './terminal/icons';
import { GlyphSwap } from './terminal/agentBlockMotion';
import { ModalShell, type ZoomFrom } from './ui/ModalShell';

/** The width a diagram is drawn at (its viewBox), which CSS keeps it near: a
 *  wide one shrinks only so far, then scrolls. */
function naturalWidth(svg: string): number | null {
  const box = svg.match(/<svg\b[^>]*?\sviewBox="[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)/)?.[1];
  const width = box ? Number(box) : NaN;
  return Number.isFinite(width) && width > 0 ? width : null;
}

/** The same SVG under its own ids: Mermaid scopes a diagram's styles and
 *  arrowheads to its id, and the inline copy stays in the document. */
function withOwnIds(svg: string, suffix: string): string {
  const ids = new Set(Array.from(svg.matchAll(/\sid="([^"]+)"/g), match => match[1]));
  if (!ids.size) return svg;
  const escapedIds = Array.from(ids, id => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const reference = new RegExp(`#(${escapedIds.join('|')})(?![\\w-])`, 'g');
  const scopeRefs = (value: string) => value.replace(reference, '$&-' + suffix);
  return svg.replace(/<style\b[^>]*>[\s\S]*?<\/style>|<[^>]+>/g, tag => {
    if (tag.startsWith('<style')) return tag.replace(/[^{}]+(?=\{)|url\([^)]+\)/g, scopeRefs);
    return tag.replace(/(\sid=")([^"]+)/g, '$1$2-' + suffix)
      .replace(/(?:href="#[^"]+"|url\([^)]+\))/g, scopeRefs)
      .replace(/(aria-(?:labelledby|describedby)=")([^"]+)/g, (_, prefix: string, names: string) =>
        prefix + names.split(' ').map(name => ids.has(name) ? `${name}-${suffix}` : name).join(' '));
  });
}

/**
 * The fullscreen drawing. Its <svg> is what travels from the answer's
 * (ModalShell's `[data-zoom-content]`): the wrapper is wider than the drawing
 * here. Marked in a layout effect of its own, which runs before the modal's.
 */
function ZoomedDiagram({ html, style }: { html: string; style: React.CSSProperties }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { ref.current?.querySelector(':scope > svg')?.setAttribute('data-zoom-content', ''); }, [html]);
  return <div ref={ref} className="michi-mermaid-svg" role="img" aria-label="Diagram" style={style} dangerouslySetInnerHTML={{ __html: html }} />;
}

function DiagramLightbox({ svg, style, zoomFrom, onClose }: { svg: string; style: React.CSSProperties; zoomFrom: ZoomFrom; onClose: () => void }) {
  // A notification's click opens its target over the pane this sits on.
  useEffect(() => leaveOverlaysEvent.subscribe(() => onClose()), [onClose]);
  const html = useMemo(() => withOwnIds(svg, 'full'), [svg]);
  return (
    <ModalShell
      open
      onClose={onClose}
      title="Diagram"
      aria-label="Diagram fullscreen"
      width={1400}
      maxHeight="88vh"
      captureEscape
      motion="zoom"
      zoomFrom={zoomFrom}
    >
      <div className="michi-mermaid-lightbox term-scrollbar">
        <ZoomedDiagram html={html} style={style} />
      </div>
    </ModalShell>
  );
}

/**
 * A finished ```mermaid fence in an answer, drawn as its diagram. Until the
 * diagram is drawn, and when it cannot be, the fence stays the code block it
 * is (`fallback`), so nothing is lost. Copy copies the source; fullscreen
 * shows the diagram larger.
 */
export default function MarkdownMermaidBlock({ source, fallback }: { source: string; fallback: React.ReactNode }) {
  const key = useMemo(() => markdownDrawingKey(source), [source]);
  const instance = useId().replace(/[^\w-]/g, '');
  const frame = useRef<HTMLDivElement>(null);
  // The diagram as the answer shows it: fullscreen grows out of it.
  const scroll = useRef<HTMLDivElement>(null);
  const drawing = useRef<HTMLDivElement>(null);
  const [zoomFrom, setZoomFrom] = useState<ZoomFrom | null>(null);
  const [drawn, setDrawn] = useState(() => ({ key, svg: cachedMarkdownDrawing(key), arriving: false }));
  const [fullscreen, setFullscreen] = useState(false);
  const { result, status, swapKey, copy } = useMarkdownCopyFeedback();
  const closeFullscreen = useCallback(() => setFullscreen(false), []);

  const cached = cachedMarkdownDrawing(key);
  useEffect(() => {
    let live = true;
    if (cached) return;
    drawMarkdownDiagram(source, key).then(
      (svg) => {
        if (!live) return;
        const box = frame.current?.getBoundingClientRect();
        const arriving = !!box && box.bottom > 0 && box.top < window.innerHeight && box.right > 0 && box.left < window.innerWidth;
        setDrawn({ key, svg, arriving });
      },
      () => { /* Not drawable: the code block stays. */ },
    );
    return () => { live = false; };
  }, [source, key, cached]);

  const raw = drawn.key === key ? drawn.svg ?? cached : cached;
  const svg = useMemo(() => raw ? withOwnIds(raw, instance) : null, [raw, instance]);
  const arriving = drawn.key === key && drawn.arriving;
  const style = useMemo(() => {
    const width = svg ? naturalWidth(svg) : null;
    return (width ? { '--mermaid-width': `${width}px` } : {}) as React.CSSProperties;
  }, [svg]);

  const copied = result === 'copied';
  return (
    <div ref={frame} className="michi-mermaid-frame" data-arriving={arriving || undefined}>
      {(!svg || arriving) && <div className="michi-mermaid-source" inert={arriving || undefined} aria-hidden={arriving || undefined}
        onAnimationEnd={event => {
          if (event.target === event.currentTarget && arriving) setDrawn(prev => ({ ...prev, arriving: false }));
        }}>{fallback}</div>}
      {svg && <div className="michi-mermaid-block" data-michi-mermaid>
        <div className="michi-code-actions">
          <button
            aria-label="Copy diagram source"
            className={copied ? 'michi-code-copy is-copied' : 'michi-code-copy'}
            onClick={event => { void copy(event, source); }}
            title="Copy source"
            type="button"
          >
            <GlyphSwap key={swapKey} glyph={copied ? 'check' : 'copy'} justify="center">
              {copied ? <CheckIcon size="lg" /> : <CopyIcon size="lg" />}
            </GlyphSwap>
          </button>
          <button
            aria-label="View diagram fullscreen"
            className="michi-code-copy"
            onClick={() => { setZoomFrom({ frame: scroll.current, content: drawing.current?.querySelector<SVGSVGElement>(':scope > svg'), scale: true }); setFullscreen(true); }}
            title="Full screen"
            type="button"
          >
            <MaximizeIcon size="lg" />
          </button>
        </div>
        <span className="sr-only" role="status">{status}</span>
        <div ref={scroll} className="michi-mermaid-scroll term-scrollbar">
          <div
            ref={drawing}
            aria-label="Diagram"
            className="michi-mermaid-svg"
            dangerouslySetInnerHTML={{ __html: svg }}
            role="img"
            style={style}
          />
        </div>
        <AnimatePresence>
          {fullscreen && (
            <DiagramLightbox key="fullscreen" svg={svg} style={style} zoomFrom={zoomFrom ?? { frame: null }} onClose={closeFullscreen} />
          )}
        </AnimatePresence>
      </div>}
    </div>
  );
}
