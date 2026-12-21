import React, { useLayoutEffect, useRef } from 'react';
import { AnimatePresence } from 'motion/react';
import type { DelegationProfileV1 } from '../../../../services/api/delegationPolicies';
import { useSwapReset } from './SettingsMotion';
import { EffortGauge } from '../../EffortGauge';
import { GlyphSlot, LabelSwap } from '../../agentBlockMotion';
import { useWidthSettle } from '../../../../motion/useWidthSettle';
import type { RuntimeCatalogResponse, RuntimeId } from '../../../../services/api';
import type { ResolvedNodeBinding } from '../../../../state/nodeBindingResolution';
import { tierLabel } from '../../delegation/delegationPresentation';
import { effortFraction, resolveComposerReasoning } from '../../composerReasoning';
import { REASONING_LABELS, type PaneMenuAnchor } from '../../PaneComposerToolbarLeft';
import { RuntimeDot, runtimeName } from '../../workflows/RuntimeDot';
import { BoltIcon, ChevronDownIcon, EffortGaugeIcon, ICON_PX } from '../../icons';
import './delegationSettings.css';

/** What a settings chip runs on: a route's profile, or the defaults new chats start from. */
export type RuntimeTarget = DelegationProfileV1;

/** The binding a target makes, read as the composer reads a chat's. */
export const targetBinding = (target: RuntimeTarget): ResolvedNodeBinding =>
  ({ runtime: target.runtimeId as RuntimeId, provider: target.providerId, model: target.modelId, reasoning: target.reasoning, source: 'global' });

/** Every level Michi names, lowest first. */
const ALL_LEVELS = Object.keys(REASONING_LABELS);

/**
 * Where a target's effort sits on its model's levels, as the composer's dial
 * and slider place it; on every level Michi names while the model's own are
 * unknown or leave the target's out.
 */
export function targetEffort(target: RuntimeTarget, catalog: Pick<RuntimeCatalogResponse, 'capabilities' | 'models' | 'providers'>): number | undefined {
  if (!target.reasoning) return undefined;
  const { levels } = resolveComposerReasoning(targetBinding(target), null, catalog.capabilities, catalog.models, catalog.providers);
  return effortFraction(levels, target.reasoning) ?? effortFraction(ALL_LEVELS, target.reasoning);
}

/** A target, drawn in its chip: runtime, model, the effort's dial and a speed tier's bolt, as the composer's model button draws them; the level's chip also names the level. */
export function TargetParts({ profile, runtime, model, effort, level = false }: { profile: RuntimeTarget; runtime: string; model: string; effort?: number; level?: boolean }) {
  if (!level) return <>
    {profile.runtimeId && <RuntimeDot runtimeId={profile.runtimeId} />}
    <span className="delegation-chip__runtime">{runtime}</span>
    <span className="delegation-chip__model">{model}</span>
    {effort !== undefined && <EffortGaugeIcon size="sm" value={effort} />}
    {profile.serviceTier && <BoltIcon size="sm" />}
  </>;
  return <>
    {profile.runtimeId && <RuntimeDot runtimeId={profile.runtimeId} />}
    {/* A runtime without models is named as a model would be. */}
    {model ? <>
      <span className="delegation-chip__runtime">{runtime}</span>
      <LabelSwap k={profile.modelId ?? 'default'}><span className="delegation-chip__model">{model}</span></LabelSwap>
    </> : <span className="delegation-chip__model">{runtime}</span>}
    <AnimatePresence initial={false}>{effort !== undefined && <GlyphSlot key="gauge" size={ICON_PX.sm} gap={8}><EffortGauge size="sm" value={effort} /></GlyphSlot>}</AnimatePresence>
    {profile.reasoning && <LabelSwap k={profile.reasoning}><span className="delegation-chip__level">{REASONING_LABELS[profile.reasoning] ?? profile.reasoning}</span></LabelSwap>}
    <AnimatePresence initial={false}>{profile.serviceTier && <GlyphSlot key="bolt" size={ICON_PX.sm} gap={8}><BoltIcon size="sm" /></GlyphSlot>}</AnimatePresence>
  </>;
}

/** What a target runs on, in words: a chip's title and its name for a screen reader. */
export function targetSummary(profile: RuntimeTarget, runtime: string, model: string): string {
  return [model ? `${runtime} ${model}` : runtime, profile.reasoning && (REASONING_LABELS[profile.reasoning] ?? profile.reasoning), profile.serviceTier && tierLabel(profile.serviceTier)]
    .filter(Boolean).join(' · ');
}

/**
 * The chip a settings row picks its target with, which opens the composer's
 * model picker (the caller renders it under `open`). A new target swaps its
 * parts in place and the chip's width settles.
 */
export function RuntimeTargetButton({ target, model, effort, open, labelledBy, emptyLabel, align, onToggle, ...aria }: {
  target: RuntimeTarget;
  /** The model's display name. */
  model: string;
  effort?: number;
  open: boolean;
  /** The row's label, which names the chip with the target's summary. */
  labelledBy: string;
  /** What the chip says without a runtime. */
  emptyLabel: string;
  /** 'end' when the chip sits at its row's end: the picker lines up with its right edge. */
  align?: 'end';
  onToggle: (anchor: PaneMenuAnchor) => void;
} & Pick<React.AriaAttributes, 'aria-invalid' | 'aria-describedby'>) {
  const button = useRef<HTMLButtonElement>(null);
  const summaryId = React.useId();
  const runtime = target.runtimeId ? runtimeName(target.runtimeId) : '';
  const targetKey = [runtime, model, target.reasoning, target.serviceTier].join('|');
  const reset = useSwapReset(targetKey);
  useWidthSettle(button, targetKey);
  useLayoutEffect(() => {
    const chip = button.current;
    if (chip?.hasAttribute('data-width-settling')) chip.getAnimations?.().forEach(animation => animation.cancel());
  }, [reset]);
  return (
    <button ref={button} type="button" className="delegation-chip delegation-target" data-empty={target.runtimeId ? undefined : ''} aria-haspopup="dialog" aria-expanded={open} {...aria}
      aria-labelledby={`${labelledBy} ${summaryId}`} onClick={(event) => {
        const trigger = event.currentTarget;
        const rect = trigger.getBoundingClientRect();
        onToggle({ x: align === 'end' ? rect.right : rect.left, y: rect.bottom + 6, anchorBottom: rect.top - 6, preferBelow: true, align, trigger });
      }}>
      {target.runtimeId ? <TargetParts key={reset} profile={target} runtime={runtime} model={model} effort={effort} level /> : <span className="delegation-chip__runtime">{emptyLabel}</span>}
      <ChevronDownIcon size="sm" className="delegation-target__chevron" />
      <span id={summaryId} className="sr-only">{target.runtimeId ? targetSummary(target, runtime, model) : emptyLabel}</span>
    </button>
  );
}
