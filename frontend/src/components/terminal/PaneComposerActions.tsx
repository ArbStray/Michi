import { DictationButton, type DictationButtonState } from './composerDictation';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { kbd } from '../../lib/platform';
import { GlyphSwap } from './agentBlockMotion';
import { ContextRing, type ContextRingProps } from './ContextRing';
import { Button } from '../ui/controls';
import { BranchIcon, CornerDownRightIcon, SendIcon, StopIcon, iconPx } from './icons';
import { composerGlyphPx } from './PaneComposerToolbarLeft';

/**
 * What the plate does: Send, or Stop while a reply streams into an empty
 * composer. A failed turn's Retry, Resume or check is the failure line's
 * (MessageBlock ErrorTail), which says what it does; the plate stays Send.
 */
export type PaneComposerSendMode = 'send' | 'stop';

/** The glyph on the send plate; a change of glyph cross-scales. */
export type PaneComposerGlyph = 'send' | 'send-next' | 'stop';

export function composerGlyph(sendMode: PaneComposerSendMode, streaming: boolean): PaneComposerGlyph {
  if (sendMode === 'stop') return 'stop';
  return streaming ? 'send-next' : 'send';
}

function PlateGlyph({ glyph, px }: { glyph: PaneComposerGlyph; px: number }) {
  switch (glyph) {
    case 'stop':
      return <StopIcon size={px} filled />;
    case 'send':
    case 'send-next':
      return <SendIcon size={px} queued={glyph === 'send-next'} />;
  }
}

interface PaneComposerActionsProps {
  dictation?: DictationButtonState;
  draftHasText: boolean;
  sendMode: PaneComposerSendMode;
  streaming: boolean;
  sendDisabled: boolean;
  onBranch: () => void;
  onSend: () => void;
  onStop: () => void;
  allowBranch?: boolean;
  /** Context window usage percentage (0–100). Shows ring indicator when present. */
  contextUsagePercentage?: number | null;
  /** Token breakdown for the ring tooltip. */
  usageSummary?: ContextRingProps['usageSummary'];
  /** What Stop also ends (e.g. a running workflow); shown as its tooltip. */
  stopHint?: string;
  /** Steer beside Stop; a phone steers from the queue's caption instead (TPane). */
  steer?: { busy: boolean; onSteer: () => void };
}

export function PaneComposerActions({
  dictation,
  draftHasText,
  sendMode,
  streaming,
  sendDisabled,
  onBranch,
  onSend,
  onStop,
  allowBranch = true,
  contextUsagePercentage,
  usageSummary,
  stopHint,
  steer,
}: PaneComposerActionsProps) {
  const phone = usePhoneLayout();
  // Send and Stop glyphs sit on the inset plate (index.css): 14px on its 26px, 16px on a phone's 32px.
  const glyph = iconPx(phone ? 'lg' : 'md');
  const glyphKind = composerGlyph(sendMode, streaming);
  return (
    <>
      <ContextRing percentage={contextUsagePercentage} usageSummary={usageSummary} />
      {draftHasText && allowBranch && (
        <button
          type="button"
          className="t-action-btn is-outline"
          onClick={onBranch}
          aria-label={`Branch (${kbd('mod', 'enter')})`}
        >
          <BranchIcon size={composerGlyphPx('branch', phone)} />
          <span className="t-action-kbd">
            Branch <span className="t-action-kbd-key">{kbd('mod', 'enter')}</span>
          </span>
        </button>
      )}

      {steer && (
        <Button className="composer-steer" busy={steer.busy}
          busyLabel="Steering…" aria-label={steer.busy ? 'Steering…' : 'Steer'}
          aria-keyshortcuts="Alt+Enter" onClick={steer.onSteer}>
          <CornerDownRightIcon size={composerGlyphPx('steer', phone)} />
          Steer <span className="composer-steer-key" aria-hidden="true">{kbd('alt', 'enter')}</span>
        </Button>
      )}
      {/* Dictation sits beside the plate on every layout, so it stays put when
          Branch or Steer appear (owner: the mic keeps one place, 2026-12-02). */}
      {dictation && <DictationButton dictation={dictation} phone={phone} />}
      <button
        type="button"
        className={
          sendMode === 'stop'
            ? 't-action-btn is-primary is-stop'
            : streaming && !sendDisabled
              ? 't-action-btn is-queue'
              : 't-action-btn is-primary'
        }
        onClick={sendMode === 'stop' ? onStop : onSend}
        disabled={sendMode === 'send' && sendDisabled}
        title={sendMode === 'stop' ? stopHint : undefined}
        aria-label={
          sendMode === 'stop'
            ? stopHint ? `Stop stream. ${stopHint}` : 'Stop stream'
            : streaming
              ? 'Send next (Enter). Sends after the current response'
              : 'Send (Enter)'
        }
      >
        <GlyphSwap glyph={glyphKind} justify="center">
          <span data-glyph={glyphKind} aria-hidden="true" style={{ display: 'inline-flex' }}>
            <PlateGlyph glyph={glyphKind} px={glyph} />
          </span>
        </GlyphSwap>
        <span className="t-action-kbd">
          {sendMode === 'stop'
            ? 'Stop'
            : <>{streaming ? 'Send next' : 'Send'} <span className="t-action-kbd-key">{kbd('enter')}</span></>
          }
        </span>
      </button>
    </>
  );
}
