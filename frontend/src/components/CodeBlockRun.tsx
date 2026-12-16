import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { CheckIcon, CloseIcon, CopyIcon, FolderIcon, LockIcon, PlayIcon, QuoteIcon, ServerIcon, SpinnerIcon, StopIcon, TerminalIcon } from './terminal/icons';
import type { CodeBlockRunTarget } from './CodeBlockRunContext';
import { cleanCommandOutput, commandNeedsConfirmation, commandRunId, hiddenCommandCharacter, hiddenCommandCharacters } from '../lib/commandRun';
import { useCommandRun } from '../state/commandRuns';
import { HoverTip, PopoverSurface } from './ui/Popover';
import { placeBelowAnchor, useAnchoredPosition } from './ui/useAnchoredPosition';
import { useOverlayFocus } from './ui/useOverlayFocus';
import { useMenuEscape } from './ui/useMenuEscape';
import { Button } from './ui/controls';
import { isImeComposing } from '../lib/ime';
import { useMarkdownCopyFeedback } from './useMarkdownCopyFeedback';

const confirmedRuns = new Set<string>();

export interface CodeBlockRunChrome {
  button: ReactNode;
  panel: ReactNode;
  running: boolean;
}

function ConfirmCommand({ command, target, anchor, onCancel, onRun }: {
  command: string;
  target: CodeBlockRunTarget;
  anchor: HTMLElement;
  onCancel(): void;
  onRun(): void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const runRef = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  useAnchoredPosition({
    anchor, surfaceRef: panelRef,
    measure: () => {
      const size = { width: panelRef.current?.offsetWidth ?? 360, height: panelRef.current?.offsetHeight ?? 240 };
      const position = placeBelowAnchor(anchor.getBoundingClientRect(), size, { align: 'end', gap: 6 });
      setPosition({ ...position, top: Math.max(8, Math.min(position.top, window.innerHeight - size.height - 8)) });
    },
  });
  useOverlayFocus({ open: true, panelRef, restore: 'always' });
  useLayoutEffect(() => { runRef.current?.focus({ preventScroll: true }); }, []);
  useMenuEscape(true, onCancel);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || isImeComposing(event) || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      if (event.target instanceof Element && event.target.closest('button')) return;
      event.preventDefault();
      event.stopPropagation();
      onRun();
    };
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !panelRef.current?.contains(event.target) && !anchor.contains(event.target)) onCancel();
    };
    window.addEventListener('keydown', key);
    document.addEventListener('pointerdown', outside);
    return () => {
      window.removeEventListener('keydown', key);
      document.removeEventListener('pointerdown', outside);
    };
  }, [anchor, onCancel, onRun]);
  const hidden = hiddenCommandCharacters(command);
  return (
    <PopoverSurface ref={panelRef} {...position} role="dialog" aria-label="Run command" escapeLayer="over"
      className="code-run-confirm" width="min(400px, calc(100vw - 16px))">
      <pre className="code-run-confirm__command">{Array.from(command).map((char, index) => hiddenCommandCharacter(char)
        ? <span className="code-run-hidden" key={index}>U+{char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}</span>
        : char)}</pre>
      {hidden > 0 && <div className="code-run-error">{hidden} hidden character{hidden === 1 ? '' : 's'}</div>}
      <div className="code-run-confirm__targets">
        <span><FolderIcon size="sm" aria-hidden />{target.cwd}</span>
        <span><ServerIcon size="sm" aria-hidden />{target.machineLabel}</span>
      </div>
      <div className="code-run-confirm__actions">
        <Button size="sm" onClick={onCancel}>Cancel</Button>
        <Button ref={runRef} size="sm" variant="primary" onClick={onRun}>Run <span aria-hidden>↵</span></Button>
      </div>
    </PopoverSurface>
  );
}

function OutputPanel({ output, dropped, running, children }: {
  output: string; dropped: number; running: boolean; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element && following.current) element.scrollTop = element.scrollHeight;
  }, [output, dropped]);
  return (
    <div className="code-run-output">
      <div className="code-run-output__text" ref={ref} onScroll={() => {
        const element = ref.current;
        if (element) following.current = element.scrollHeight - element.scrollTop - element.clientHeight < 16;
      }}>
        {dropped > 0 && <div className="code-run-muted">… earlier output dropped</div>}
        {output || (!running && <span className="code-run-muted">No output</span>)}
      </div>
      {children}
    </div>
  );
}

export function CodeBlockRun({ target, command, blockRef, children }: {
  target: CodeBlockRunTarget;
  command: string;
  blockRef: RefObject<HTMLDivElement | null>;
  children(chrome: CodeBlockRunChrome): ReactNode;
}) {
  const id = useMemo(() => commandRunId(target.workspaceId, target.nodeId, target.messageId, command), [target.workspaceId, target.nodeId, target.messageId, command]);
  const { store, snapshot, availability } = useCommandRun(target.connectionId, id);
  const { run, error, busy } = snapshot;
  const running = run?.state === 'running';
  const locked = availability?.available === false;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [confirm, setConfirm] = useState(false);
  const [tip, setTip] = useState(false);
  const [actionError, setActionError] = useState('');
  const [now, setNow] = useState(Date.now);
  const { copy, result: copyResult, status: copyStatus } = useMarkdownCopyFeedback();
  const output = useMemo(() => cleanCommandOutput(snapshot.output), [snapshot.output]);
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running, run?.instance]);
  const start = () => {
    setConfirm(false);
    setTip(false);
    setActionError('');
    void store.start({ runId: id, command, cwd: target.cwd });
  };
  const confirmRun = () => {
    confirmedRuns.add(`${target.connectionId}/${id}`);
    start();
  };
  const click = () => {
    if (locked) { setTip((shown) => !shown); return; }
    if (running) { void store.stop(id); return; }
    if (busy || !availability) return;
    const scroll = blockRef.current?.querySelector('.michi-code-scroll');
    const overflow = !!scroll && scroll.scrollWidth > scroll.clientWidth;
    if (!confirmedRuns.has(`${target.connectionId}/${id}`) && commandNeedsConfirmation(command, overflow)) setConfirm(true);
    else start();
  };
  const elapsed = run ? Math.max(0, ((run.endedAt ?? now) - run.startedAt) / 1000) : 0;
  const duration = elapsed < 10 && !running && run?.state !== 'stopped' ? `${elapsed.toFixed(1)}s` : `${Math.floor(elapsed)}s`;
  const failed = run?.state === 'exited' && run.exitCode !== 0;
  const label = running ? 'Running' : run?.state === 'stopped' ? 'Stopped' : run ? `Exited ${run.exitCode ?? 0}` : '';
  const action = (name: string, icon: ReactNode, onClick: (event: React.MouseEvent<HTMLButtonElement>) => void) => (
    <HoverTip label={name}><button type="button" aria-label={name} className="code-run-action" onClick={onClick} aria-disabled={busy || undefined}>{icon}</button></HoverTip>
  );
  const footer = (
    <div className="code-run-footer">
      <span className={error || actionError ? 'code-run-error' : undefined}>
        {error || actionError || (
          <>{running ? <SpinnerIcon className="code-run-spinner" size="sm" aria-hidden />
            : run?.state === 'stopped' ? <StopIcon filled size={10} aria-hidden />
              : failed ? <CloseIcon className="code-run-error" size="sm" aria-hidden /> : <CheckIcon className="code-run-success" size="sm" aria-hidden />}
          {running ? duration : run?.state === 'stopped' ? `Stopped · ${duration}` : `exit ${run?.exitCode ?? 0} · ${duration}`}</>
        )}
      </span>
      {run && !running && <div className="code-run-footer__actions">
        {action('Add to message', <QuoteIcon size="md" />, () => {
          if (busy || !blockRef.current) return;
          target.addToMessage(`$ ${command}${output ? `\n${output.slice(-4000)}` : ''}`, blockRef.current);
        })}
        {action('Copy output', copyResult === 'copied' ? <CheckIcon size="md" /> : <CopyIcon size="md" />, (event) => { if (!busy) void copy(event, output); })}
        {action('Open in Terminal', <TerminalIcon size="md" />, () => {
          if (busy) return;
          setActionError('');
          try {
            void Promise.resolve(target.openInTerminal(command)).catch((failure: unknown) => {
              setActionError(failure instanceof Error ? failure.message : 'The terminal could not open.');
            });
          }
          catch (failure) { setActionError(failure instanceof Error ? failure.message : 'The terminal could not open.'); }
        })}
        {action('Clear', <CloseIcon size="md" />, () => { if (!busy) { setActionError(''); void store.clear(id); } })}
      </div>}
    </div>
  );
  return children({
    running,
    button: <>
      <HoverTip label={running && !locked ? 'Stop' : 'Run'} disabled={confirm}>
        <button ref={buttonRef} type="button" className="michi-code-copy code-run-button" aria-label={running && !locked ? 'Stop' : 'Run'}
          aria-disabled={locked || busy || !availability || undefined} aria-busy={busy || undefined} aria-haspopup={!running && !locked ? 'dialog' : undefined}
          aria-expanded={confirm || undefined} onClick={click}>
          {locked ? <LockIcon size="md" aria-hidden /> : running ? <StopIcon filled size="sm" aria-hidden /> : <PlayIcon size="lg" aria-hidden />}
        </button>
      </HoverTip>
      {confirm && buttonRef.current && <ConfirmCommand command={command} target={target} anchor={buttonRef.current} onCancel={() => setConfirm(false)} onRun={confirmRun} />}
    </>,
    panel: <>
      <span className="sr-only" role="status" aria-live="polite">{label}</span>
      <span className="sr-only" role="status">{copyStatus}</span>
      {tip && locked && <div className="code-run-tip">{availability.message}</div>}
      {run ? <OutputPanel key={run.instance} output={output} dropped={run.droppedChars} running={running}>{footer}</OutputPanel>
        : (error || actionError) ? <div className="code-run-output">{footer}</div> : null}
    </>,
  });
}
