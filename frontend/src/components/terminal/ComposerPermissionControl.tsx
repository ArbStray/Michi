import { useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { runtimeShortLabel, type ChatPermissionChoice } from 'michi-shared';
import { CrewReconnectChip, useCrewIntegration } from './CrewIntegrationStatus';
import { activeBackendApiBase } from '../../config/backendConnections';
import ContextMenu, { menuOpenKey, type MenuItem } from '../ContextMenu';
import { CheckIcon, FastForwardIcon, ShieldAskIcon, ShieldIcon, ShieldOffIcon, type IconSize } from './icons';
import { composerGlyphPx, composerMenuBelowEdge, composerMenusOpenBelow, type PaneMenuAnchor } from './PaneComposerToolbarLeft';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { toast } from 'sonner';
import { displayedPermissionChoice, ORDERED_PERMISSION_CHOICES, supportsChatYolo, TRUST_WITHOUT_SANDBOX_DESCRIPTION, type DeclaredFullAccess } from '../../lib/chatPermissionModes';
import { HoverTip } from '../ui/Popover';
import { BusyLabel } from '../ui/controls';
import { useElapsed } from '../ui/Loading';
import { SPINNER_DELAY_MS } from '../../motion/tokens';
import { useToolbarLabelMotion } from './useToolbarLabelMotion';
import { GlyphSwap, LabelSwap } from './agentBlockMotion';

export { PERMISSION_CHOICES } from '../../lib/chatPermissionModes';

/**
 * One mark per mode, so the four read apart even icon-only (UX-IN-02): Ask a
 * shield that asks, Approve for me a shield that approves, Trust the shield
 * struck through, YOLO ⏵⏵ (in the danger hue on the chip, ST-16).
 */
const MODE_ICON: Record<ChatPermissionChoice, typeof ShieldIcon> = { ask: ShieldAskIcon, approve: ShieldIcon, trust: ShieldOffIcon, yolo: FastForwardIcon };
export function PermissionModeIcon({ mode, size }: { mode: ChatPermissionChoice; size?: IconSize }) {
  const Icon = MODE_ICON[mode] ?? ShieldAskIcon;
  return <Icon size={size} />;
}

/** Same chip, anchor and ContextMenu used by the Composer agent picker. */
interface PermissionControlProps {
  apiBase?: string;
  mode: ChatPermissionChoice;
  /** One chat's runtime, or all registered runtimes for the global setting. */
  runtimeIds: readonly string[];
  /** Runtimes offering Approve for me (approveForMeRuntimeIds of the agent status). */
  approveForMeRuntimeIds?: readonly string[];
  /** What runtimes that say report about YOLO (declaredFullAccess of the agent status). */
  fullAccess?: DeclaredFullAccess;
  onChange: (mode: ChatPermissionChoice) => void | Promise<void>;
  disabled?: boolean;
  disabledReason?: string;
  compact?: boolean;
  scope?: 'chat' | 'global';
  /**
   * What switching into or out of YOLO also does (Claude restarts on the
   * next message, ending a running workflow); shown on those choices.
   */
  yoloRestartHint?: string;
}

export function ComposerPermissionControl(props: PermissionControlProps) {
  const apiBase = props.apiBase ?? activeBackendApiBase();
  const crewOnly = props.runtimeIds.length === 1 && props.runtimeIds[0] === 'crew';
  const crewStatus = useCrewIntegration(apiBase, crewOnly);
  if (crewOnly && crewStatus?.reconnectRequired && !crewStatus.updateRequired) return <CrewReconnectChip apiBase={apiBase} />;
  return <PermissionChip {...props} crewOnly={crewOnly} crewStatus={crewStatus} />;
}

function PermissionChip({ mode, runtimeIds, approveForMeRuntimeIds = [], fullAccess = {}, onChange, disabled = false, disabledReason, compact = false, scope = 'chat', yoloRestartHint, crewOnly, crewStatus }: PermissionControlProps & {
  crewOnly: boolean; crewStatus: ReturnType<typeof useCrewIntegration>;
}) {
  const [anchor, setAnchor] = useState<PaneMenuAnchor | null>(null);
  const [saving, setSaving] = useState(false);
  const showSaving = useElapsed(saving ? SPINNER_DELAY_MS : null);
  const phone = usePhoneLayout();
  let setup: { label: string; detail: string } | undefined;
  if (crewOnly && (!crewStatus?.approvals || !crewStatus.mcpDeclared || !crewStatus.mcpRouted || crewStatus.updateRequired)) {
    const label = !crewStatus ? 'Checking Crew setup…' : crewStatus.unavailable ? 'Crew setup unavailable' : crewStatus.updateRequired ? 'Sync Crew App' : 'Crew setup required';
    const detail = !crewStatus ? 'Checking required Michi MCP and approval setup.' : crewStatus.unavailable
      ? 'Could not verify Crew setup. Check the Michi backend connection and retry.'
      : crewStatus.updateRequired ? `Crew App ${crewStatus.installedVersion ?? 'unknown'} is older than ${crewStatus.expectedVersion}. Update Michi, then Sync michi-crew-runtime in Crew Apps. Refresh custom or temporary sources with the compatibility helper first.`
      : 'Install the crew-app directory from your Michi installation in Crew, grant sessionApproval, enable and approve Michi MCP Stub / Routed, then restart the Gateway. Chats and approvals stay in Michi.';
    setup = { label, detail };
  }
  const supportsYolo = runtimeIds.some((id) => supportsChatYolo(id, fullAccess));
  const supportsApprove = runtimeIds.some((id) => approveForMeRuntimeIds.includes(id));
  const displayedMode = displayedPermissionChoice(mode, supportsYolo, supportsApprove);
  const label = setup?.label ?? ORDERED_PERMISSION_CHOICES.find((choice) => choice.mode === displayedMode)?.label ?? 'Ask';
  const { ref: chipRef, settledLayer } = useToolbarLabelMotion(label, showSaving);
  // Only the global setting can reach runtimes without it; they use Ask.
  const approveScopeNote = scope === 'global' && runtimeIds.some((id) => !approveForMeRuntimeIds.includes(id)) ? ' Other runtimes use Ask.' : '';
  const crossesYolo = (next: ChatPermissionChoice) => (next === 'yolo') !== (displayedMode === 'yolo');
  const baseTitle = `Permissions: ${label} · ${scope === 'global' ? 'all chats' : 'this chat'}`;
  const choices: MenuItem[] = ORDERED_PERMISSION_CHOICES.map((choice) => {
    const unsupported = (choice.mode === 'yolo' && !supportsYolo) || (choice.mode === 'approve' && !supportsApprove);
    return {
      id: choice.mode, label: choice.label,
      disabled: unsupported,
      danger: choice.mode === 'yolo',
      sublabel: unsupported ? `Not on ${runtimeIds.map((id) => runtimeShortLabel(id) ?? id).join(', ')}` : [
        choice.mode === 'trust' && !supportsYolo ? TRUST_WITHOUT_SANDBOX_DESCRIPTION
          : choice.mode === 'approve' ? `${choice.description}${approveScopeNote}` : choice.description,
        yoloRestartHint && supportsYolo && crossesYolo(choice.mode) ? yoloRestartHint : undefined,
      ].filter(Boolean).join(' '),
      glyph: choice.mode === displayedMode ? <CheckIcon size="sm" /> : undefined,
      run: () => {
        setSaving(true);
        void Promise.resolve().then(() => onChange(choice.mode))
          .catch((error: unknown) => toast.error(error instanceof Error ? error.message : 'Failed to save permissions'))
          .finally(() => setSaving(false));
      },
    };
  });
  return <>
    {/* Every label here is a short word, and "A…" says less than the shield
        alone, so this chip keeps its width and a crowded toolbar takes the
        space from the model name instead. Callers switch it to icon-only. */}
    <HoverTip label={setup?.detail ?? (disabled && disabledReason ? disabledReason : baseTitle)}>
    <button ref={chipRef} type="button" className="t-toolbar-chip t-permission-chip" data-mode={setup ? undefined : displayedMode} data-icononly={(!setup && compact) || undefined} style={{ flexShrink: 0 }}
      disabled={setup ? true : undefined} role={setup ? 'status' : undefined} tabIndex={setup ? -1 : undefined}
      aria-label={setup ? undefined : `Permissions: ${label}`} title={setup?.detail ?? (yoloRestartHint && supportsYolo ? `${baseTitle}. ${yoloRestartHint}` : baseTitle)}
      aria-haspopup={setup ? undefined : 'menu'} aria-expanded={setup ? undefined : !!anchor && !disabled}
      // While a choice saves the chip only refuses clicks, so keyboard focus stays on it.
      aria-disabled={disabled || saving || undefined} aria-busy={saving || undefined}
      onClick={(event) => {
        event.stopPropagation();
        if (setup || disabled || saving) return;
        const rect = event.currentTarget.getBoundingClientRect();
        setAnchor(anchor ? null : { x: rect.left, y: composerMenuBelowEdge(event.currentTarget), anchorBottom: rect.top - 6, trigger: event.currentTarget,
          preferBelow: composerMenusOpenBelow(event.currentTarget) });
      }} onKeyDown={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          if (!anchor) event.currentTarget.click();
        }
      }}>
      {!setup && <GlyphSwap key={settledLayer} glyph={displayedMode}>
        <PermissionModeIcon mode={displayedMode} size={composerGlyphPx(displayedMode === 'yolo' ? 'yolo' : 'permission', phone)} />
      </GlyphSwap>}
      <span className="t-chip-label"><LabelSwap key={settledLayer} k={label}>
        {showSaving ? <BusyLabel busy label="Saving…">{label}</BusyLabel> : <span title={setup?.detail}>{label}</span>}
      </LabelSwap></span>
    </button>
    </HoverTip>
    <AnimatePresence>{anchor && !disabled && !setup && <ContextMenu key={menuOpenKey(anchor)} {...anchor} menuKind="agents" width={300}
      onClose={() => setAnchor(null)} sections={[
        { label: scope === 'global' ? 'Permissions · all chats' : 'Permissions · this chat', items: choices.filter((choice) => choice.id !== 'yolo') },
        { items: choices.filter((choice) => choice.id === 'yolo') },
      ]} />}</AnimatePresence>
  </>;
}
