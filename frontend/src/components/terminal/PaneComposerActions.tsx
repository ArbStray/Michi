import { focusPaneComposer } from './paneFocus';
import { DictationButton, type DictationButtonState } from './composerDictation';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { kbd } from '../../lib/platform';
import { GlyphSwap } from './agentBlockMotion';
import { ContextRing, type ContextRingProps } from './ContextRing';
import { Button } from '../ui/controls';
import { HoverTip } from '../ui/Popover';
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
  /**
   * Why Send can't go now (an attachment the model can't read): the plate
   * stays focusable, aria-disabled, and its tip says so (UX-RV-02).
   */
  sendBlockedReason?: string;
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
  sendBlockedReason,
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
  const blocked = sendMode === 'send' && !!sendBlockedReason;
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
          aria-keyshortcuts="Alt+Enter" onClick={(event) => {
            if (!phone && event.currentTarget.closest('.terminal-composer')?.contains(document.activeElement)) focusPaneComposer(event.currentTarget);
            steer.onSteer();
          }}>
          <CornerDownRightIcon size={composerGlyphPx('steer', phone)} />
          Steer <span className="composer-steer-key" aria-hidden="true">{kbd('alt', 'enter')}</span>
        </Button>
      )}
      {/* Dictation sits beside the plate on every layout, so it stays put when
          Branch or Steer appear (owner: the mic keeps one place, 2026-12-02). */}
      {dictation && <DictationButton dictation={dictation} phone={phone} />}
      <HoverTip label={sendBlockedReason} disabled={!blocked}>
      <button
        type="button"
        className={
          sendMode === 'stop'
            ? 't-action-btn is-primary is-stop'
            : streaming && !sendDisabled && !blocked
              ? 't-action-btn is-queue'
              : 't-action-btn is-primary'
        }
        onClick={sendMode === 'stop' ? onStop : blocked ? undefined : onSend}
        disabled={sendMode === 'send' && sendDisabled && !blocked}
        aria-disabled={blocked || undefined}
        title={sendMode === 'stop' ? stopHint : undefined}
        aria-label={
          sendMode === 'stop'
            ? stopHint ? `Stop stream. ${stopHint}` : 'Stop stream'
            : blocked
              ? `Send. ${sendBlockedReason}`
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
      </HoverTip>
    </>
  );
}
