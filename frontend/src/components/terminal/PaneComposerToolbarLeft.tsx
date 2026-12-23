import type { MouseEvent } from 'react';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import type { AgentStatus, SessionMode } from '../../services/api';
import { HoverTip } from '../ui/Popover';
import { AgentIcon, AtSignIcon, PlusIcon } from './icons';
import { GlyphSwap, LabelSwap } from './agentBlockMotion';
import { useToolbarLabelMotion } from './useToolbarLabelMotion';

/**
 * A pointer press on + or @ leaves focus where it is, as the click-only chips
 * did: focus moving onto a chip would open the phone's resting composer under
 * the pointer before the click lands, and @ goes in at the field's caret. The
 * keyboard still reaches them with Tab.
 */
const keepFocus = (e: MouseEvent) => e.preventDefault();

/** What every composer toolbar glyph draws, in CSS px: 12.5 on desktop, 14.25 on a phone. */
export const composerGlyphDrawn = (phone: boolean) => (phone ? 14.25 : 12.5);

/**
 * How much of its box each toolbar glyph's drawing fills, its larger side
 * measured with getBoundingClientRect at 100px. A box of drawn / share makes
 * the drawing composerGlyphDrawn, so +, a shield and a maker's mark read the
 * same size side by side. e2e/specs/composer-alignment.spec.ts measures them.
 */
const GLYPH_SHARE = {
  attach: 0.714, // PlusIcon
  mention: 0.833, // AtSignIcon
  agent: 0.788, // AgentIcon
  permission: 0.886, // the shields: Ask, Approve for me, Trust
  yolo: 0.829, // FastForwardIcon, YOLO's permission glyph
  mark: 0.889, // Claude, OpenAI, Gemini; Kiro is 0.903
  chip: 0.833, // CpuIcon, for a model with no mark
  bolt: 0.914, // BoltIcon, a speed tier on the model chip
  gauge: 0.843, // EffortGaugeIcon, the model chip's effort
  branch: 0.792, // BranchIcon
  steer: 0.667, // CornerDownRightIcon
  dictate: 0.833, // MicIcon, composer dictation
  folder: 0.857, // FolderIcon, Home's workspace chip
} as const;
type ComposerGlyph = keyof typeof GLYPH_SHARE;

/** The box size, in half pixels, that draws `glyph` at the toolbar's one size. */
export const composerGlyphPx = (glyph: ComposerGlyph, phone: boolean) =>
  Math.round((composerGlyphDrawn(phone) / GLYPH_SHARE[glyph]) * 2) / 2;

export const REASONING_LABELS: Record<string, string> = {
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

/** Toolbar menus open downward, off the draft, where the toolbar is near the
 *  top of the screen: the tray under the composer, and Home, whose composer
 *  sits at the top of the page. Elsewhere they open above. */
export const composerMenusOpenBelow = (trigger: Element) => !!trigger.closest('.composer-tray, .home-compose');

/** Where a toolbar menu's top goes when it opens below: 6px under the
 *  composer's frame, which would otherwise cover the frame's bottom edge.
 *  A trigger outside the frame (the tray) is measured from itself. */
export const composerMenuBelowEdge = (trigger: Element) =>
  (trigger.closest('.terminal-composer') ?? trigger).getBoundingClientRect().bottom + 6;

export interface PaneMenuAnchor {
  x: number;
  y: number;
  anchorBottom?: number;
  /** Open below the trigger, flipping above only when it does not fit
   *  (composerMenusOpenBelow). */
  preferBelow?: boolean;
  align?: 'start' | 'end';
  trigger?: HTMLButtonElement;
  keyboard?: boolean;
}

/** Where the model picker opens from a button in the composer's blocks (the
 *  held attachments' Switch model): from that button's start edge. */
export const switchModelAnchor = (trigger: HTMLButtonElement, keyboard: boolean): PaneMenuAnchor => {
  const rect = trigger.getBoundingClientRect();
  return { x: rect.left, y: composerMenuBelowEdge(trigger), anchorBottom: rect.top - 6,
    preferBelow: composerMenusOpenBelow(trigger), align: 'start', trigger, keyboard };
};

interface PaneComposerToolbarLeftProps {
  canAttach: boolean;
  /** Show + (attach) and @ (mention). Off where neither does anything (the Michi assistant). */
  contextTools?: boolean;
  toolbarTier: 0 | 1 | 2;
  enableAgentChip?: boolean;
  currentMode?: SessionMode;
  currentModeId?: string;
  availableModesCount: number;
  /** Whether the chat's own runtime lists modes; absent follows the default runtime's. */
  modesSupported?: boolean;
  agentStatus: AgentStatus | null;
  onPickFile: () => void;
  onInsertMentionTrigger: () => void;
  /** Called on every agent-chip press; the owner toggles the menu. */
  onOpenAgentMenu: (anchor: PaneMenuAnchor) => void;
  agentMenuOpen?: boolean;
}

export function PaneComposerToolbarLeft({
  canAttach,
  contextTools = true,
  toolbarTier,
  enableAgentChip = true,
  currentMode,
  currentModeId,
  availableModesCount,
  agentStatus,
  modesSupported = agentStatus?.capabilities.modes,
  onPickFile,
  onInsertMentionTrigger,
  onOpenAgentMenu,
  agentMenuOpen = false,
}: PaneComposerToolbarLeftProps) {
  const showAgentChip =
    enableAgentChip &&
    toolbarTier < 2 &&
    modesSupported !== false &&
    !!(
      currentMode ||
      currentModeId ||
      availableModesCount > 0 ||
      modesSupported === true
    );
  const phone = usePhoneLayout();

  return (
    <>
      {contextTools && (
        <>
          {/* Without a workspace the chip stays focusable and says why on hover and on focus (ST-12). */}
          <HoverTip label={canAttach ? 'Attach file' : 'Open a workspace to attach files'}>
            <button
              type="button"
              className="t-toolbar-chip composer-attach"
              aria-label="Attach file"
              aria-disabled={!canAttach || undefined}
              onMouseDown={keepFocus}
              onClick={(e) => {
                e.stopPropagation();
                if (canAttach) onPickFile();
              }}
              style={{ flexShrink: 0, padding: 0, width: 'var(--composer-chip-height, 30px)', justifyContent: 'center', lineHeight: 1 }}
            >
              <PlusIcon size={composerGlyphPx('attach', phone)} />
            </button>
          </HoverTip>

          <HoverTip label="Mention a chat or artifact">
            <button
              type="button"
              className="t-toolbar-chip composer-mention"
              aria-label="Mention a chat or artifact"
              onMouseDown={keepFocus}
              onClick={onInsertMentionTrigger}
              style={{ flexShrink: 0, padding: 0, width: 'var(--composer-chip-height, 30px)', justifyContent: 'center', lineHeight: 1 }}
            >
              <AtSignIcon size={composerGlyphPx('mention', phone)} />
            </button>
          </HoverTip>
        </>
      )}

      {showAgentChip && <AgentChip label={currentMode?.name ?? currentModeId ?? 'agent'} compact={toolbarTier >= 1}
        phone={phone} open={agentMenuOpen} onOpen={onOpenAgentMenu} />}
    </>
  );
}

function AgentChip({ label, compact, phone, open, onOpen }: {
  label: string; compact: boolean; phone: boolean; open: boolean;
  onOpen: PaneComposerToolbarLeftProps['onOpenAgentMenu'];
}) {
  const { ref, settledLayer } = useToolbarLabelMotion(label);
  return (
    <button ref={ref} type="button" className="t-toolbar-chip composer-agent-chip"
      data-icononly={compact || undefined} title={`Switch agent — ${label}`} aria-haspopup="menu" aria-expanded={open}
      onClick={(event) => {
        event.stopPropagation();
        const trigger = event.currentTarget;
        const rect = trigger.getBoundingClientRect();
        onOpen({ x: rect.left, y: composerMenuBelowEdge(trigger), anchorBottom: rect.top - 6, preferBelow: composerMenusOpenBelow(trigger), trigger });
      }}>
      <GlyphSwap key={settledLayer} glyph={label}><AgentIcon size={composerGlyphPx('agent', phone)} /></GlyphSwap>
      <span className="t-chip-label"><LabelSwap key={settledLayer} k={label}>{label}</LabelSwap></span>
    </button>
  );
}
