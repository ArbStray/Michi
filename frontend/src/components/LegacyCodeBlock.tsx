import { HoverTip } from './ui/Popover';
import React, { Suspense, startTransition, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { isCommandRunLanguage } from 'michi-shared';
import { CodeBlockRun, type CodeBlockRunChrome } from './CodeBlockRun';
import { CodeBlockRunContext } from './CodeBlockRunContext';
import { commandFromCode } from '../lib/commandRun';
import CodeBlockPlainLines from './CodeBlockPlainLines';
import { useMarkdownCopyFeedback } from './useMarkdownCopyFeedback';
import { downloadText } from '../lib/download';
import { CheckIcon, CopyIcon, ExportIcon, ServerIcon } from './terminal/icons';

import { GlyphSwap } from './terminal/agentBlockMotion';

const languageClassRe = /(?:^|\s)language-([^\s]+)/;
let loadedHighlight: typeof import('./LegacyHighlightedCode') | undefined;
const HighlightedCode = React.lazy(async () => {
  loadedHighlight = await import('./LegacyHighlightedCode');
  return loadedHighlight;
});

export function languageFromClassName(className: string | undefined): string {
  return className?.match(languageClassRe)?.[1] ?? '';
}

function trimCodeFenceNewline(value: string): string {
  return value.endsWith('\n') ? value.slice(0, -1) : value;
}

export interface LegacyCodeBlockProps {
  text: string;
  className?: string;
  language?: string;
  deferHighlight?: boolean;
  runDisabled?: boolean;
  lineNumbers?: boolean;
  showDownload?: boolean;
  tail?: React.ReactNode;
  /** Only https URLs in the code become links. */
  httpsLinksOnly?: boolean;
  'data-michi-code-block'?: boolean;
}

function LegacyCodeBlock({
  text,
  className,
  language,
  deferHighlight = false,
  runDisabled = false,
  lineNumbers = false,
  showDownload = false,
  tail,
  httpsLinksOnly = false,
}: LegacyCodeBlockProps) {
  const elementRef = useRef<HTMLDivElement>(null);
  const runTarget = useContext(CodeBlockRunContext);
  const source = useMemo(() => trimCodeFenceNewline(text), [text]);
  const resolvedLanguage = language || languageFromClassName(className) || 'text';
  const command = commandFromCode(text, resolvedLanguage);
  const canRun = !!runTarget && !runDisabled && !tail && isCommandRunLanguage(resolvedLanguage) && !!command.trim();
  const highlightable = !deferHighlight && resolvedLanguage !== 'text' && source.trim().length > 0;
  const cached = highlightable && !!loadedHighlight?.cachedCode(source, resolvedLanguage);
  const [nearViewport, setNearViewport] = useState(() => cached || typeof IntersectionObserver === 'undefined');
  const shouldHighlight = highlightable && (nearViewport || cached);

  useEffect(() => {
    const element = elementRef.current;
    if (!element || !highlightable || shouldHighlight || typeof IntersectionObserver === 'undefined') return;
    // Plain code keeps its geometry and copy behavior; offscreen tokens need
    // neither Shiki work nor a second React commit during pane entry.
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      startTransition(() => setNearViewport(true));
    }, { rootMargin: '200px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [highlightable, shouldHighlight]);

  const { result: copyResult, status, swapKey, copy } = useMarkdownCopyFeedback();
  const copied = copyResult === 'copied';

  const downloadCode = () => {
    downloadText(`code.${resolvedLanguage === 'text' ? 'txt' : resolvedLanguage}`, source, 'text/plain;charset=utf-8');
  };

  const copyButton = (
    <HoverTip label="Copy code">
      <button
        aria-label="Copy code"
        className={copied ? 'michi-code-copy is-copied' : 'michi-code-copy'}
        onClick={event => { void copy(event, source); }}
        type="button"
      >
        <GlyphSwap key={swapKey} glyph={copied ? 'check' : 'copy'} justify="center">
          {copied ? <CheckIcon size="lg" /> : <CopyIcon size="lg" />}
        </GlyphSwap>
      </button>
    </HoverTip>
  );

  const renderBlock = (run?: CodeBlockRunChrome) => (
    <div
      ref={elementRef}
      className={`michi-code-block${run ? ' has-command-run' : ''}`}
      data-running={run?.running || undefined}
      data-language={resolvedLanguage}
      data-michi-code-block
    >
      <span className="sr-only" role="status">{status}</span>
      <div className="michi-code-header">
        <span className="michi-code-language">{resolvedLanguage}</span>
        {canRun && runTarget?.remote && <span className="code-run-machine"><ServerIcon size={11} aria-hidden />{runTarget.machineLabel}</span>}
      </div>
      <div className="michi-code-body">
        {(showDownload || run) ? (
          <div className="michi-code-actions">
            {run?.button}
            {copyButton}
            {showDownload && <button
              aria-label="Download code"
              className="michi-code-download"
              onClick={downloadCode}
              type="button"
            >
              <ExportIcon size="lg" />
            </button>}
          </div>
        ) : copyButton}
        <div className="michi-code-scroll">
          <pre className="michi-code-pre">
            <code className={className}>
              {shouldHighlight ? (
                <Suspense fallback={<CodeBlockPlainLines source={source} tail={tail} lineNumbers={lineNumbers} httpsLinksOnly={httpsLinksOnly} />}>
                  <HighlightedCode language={resolvedLanguage} source={source} tail={tail} lineNumbers={lineNumbers} httpsLinksOnly={httpsLinksOnly} />
                </Suspense>
              ) : (
                <CodeBlockPlainLines source={source} tail={tail} lineNumbers={lineNumbers} httpsLinksOnly={httpsLinksOnly} />
              )}
            </code>
          </pre>
        </div>
      </div>
      {run?.panel}
    </div>
  );
  return canRun && runTarget ? <CodeBlockRun target={runTarget} command={command} blockRef={elementRef}>{renderBlock}</CodeBlockRun> : renderBlock();
}

export default React.memo(LegacyCodeBlock);
