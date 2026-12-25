import { useLayoutEffect, useMemo, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useChatNode } from '../../state/chatStore';
import { visibleMessageText } from '../../state/assistantBlocks';
import { TERM_PROSE_CLASS, UNTRUSTED_MARKDOWN } from '../markdownProse';
import StreamingMarkdownContent from './StreamingMarkdownContent';
import { CloseIcon, ExternalLinkIcon } from './icons';

interface ViewRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface SelectionGeometry {
  anchor: ViewRect;
  highlights: ViewRect[];
}

export interface FileSelectionAnswerProps {
  nodeId: string;
  question: string;
  range: Range;
  containerRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  onOpenChat: () => void;
}

function viewRect(rect: Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom' | 'width' | 'height'>): ViewRect {
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
}

export function measureFileSelection(range: Range, container: HTMLElement): SelectionGeometry | null {
  if (!container.isConnected || !range.commonAncestorContainer.isConnected || !container.contains(range.commonAncestorContainer)) return null;
  const viewport = container.getBoundingClientRect();
  const highlights = Array.from(range.getClientRects())
    .filter(rect => rect.width > 0 && rect.height > 0)
    .map(viewRect)
    .filter(rect => rect.bottom > viewport.top && rect.top < viewport.bottom && rect.right > viewport.left && rect.left < viewport.right);
  if (highlights.length === 0) return null;
  return { anchor: highlights[0], highlights };
}

export function placeFileSelectionAnswer(anchor: ViewRect, viewportWidth: number): { left: number; top: number; width: number; above: boolean } {
  const width = Math.max(260, Math.min(440, viewportWidth - 24));
  const left = Math.max(12, Math.min(anchor.left + anchor.width / 2 - width / 2, viewportWidth - width - 12));
  const above = anchor.top >= 150;
  return { left, top: above ? anchor.top - 10 : anchor.bottom + 10, width, above };
}

export default function FileSelectionAnswer({ nodeId, question, range, containerRef, onClose, onOpenChat }: FileSelectionAnswerProps) {
  const node = useChatNode(nodeId);
  const [geometry, setGeometry] = useState<SelectionGeometry | null>(null);

  useLayoutEffect(() => {
    let frame: number | null = null;
    const update = () => {
      frame = null;
      const container = containerRef.current;
      setGeometry(container ? measureFileSelection(range, container) : null);
    };
    const schedule = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);
    const observer = typeof ResizeObserver === 'undefined' || !containerRef.current ? null : new ResizeObserver(schedule);
    if (observer && containerRef.current) observer.observe(containerRef.current);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
    };
  }, [containerRef, range]);

  const assistant = useMemo(() => {
    const messages = node?.messages ?? [];
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index].role === 'assistant') return messages[index];
    }
    return undefined;
  }, [node?.messages]);
  const answer = assistant ? visibleMessageText(assistant) : '';
  const status = node?.status === 'error'
    ? node.error || 'The answer failed.'
    : !answer
      ? 'loading'
      : null;
  if (!geometry) return null;

  const placement = placeFileSelectionAnswer(geometry.anchor, window.innerWidth);
  return createPortal(<>
    <div className="file-inline-answer-highlight" aria-hidden="true">
      {geometry.highlights.map((rect, index) => (
        <span key={`${index}-${rect.left}-${rect.top}`} style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }} />
      ))}
    </div>
    <section
      className="file-inline-answer"
      role="dialog"
      aria-label="AI answer for selection"
      style={{ left: placement.left, top: placement.top, width: placement.width, transform: placement.above ? 'translateY(-100%)' : undefined }}
    >
      <header className="file-inline-answer__header">
        <span title={question}>{question}</span>
        <button type="button" className="t-text-btn" onClick={onOpenChat}><ExternalLinkIcon size="sm" />Open full chat</button>
        <button type="button" className="t-icon-btn" aria-label="Close inline answer" onClick={onClose}><CloseIcon size="sm" /></button>
      </header>
      <div className="file-inline-answer__body" aria-live="polite">
        {answer ? <StreamingMarkdownContent text={answer} size="sm" className={TERM_PROSE_CLASS} features={UNTRUSTED_MARKDOWN} /> : null}
        {status === 'loading' ? (
          <div className="file-inline-answer__status" aria-label="Loading" role="status">
            <span className="typing-dot" />
            <span className="typing-dot" style={{ animationDelay: '.15s' }} />
            <span className="typing-dot" style={{ animationDelay: '.3s' }} />
          </div>
        ) : status ? (
          <div className={node?.status === 'error' ? 'file-inline-answer__status is-error' : 'file-inline-answer__status'} role="status">{status}</div>
        ) : null}
      </div>
    </section>
  </>, document.body);
}
