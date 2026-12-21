import React from 'react';
import { AnimatePresence } from 'motion/react';
import { BOT_COLORS, BOT_SHAPES, type BotColor, type BotShape } from 'michi-shared';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../../config/backendConnections';
import { useRuntimeCatalog } from '../../../hooks/useRuntimeCatalog';
import { modelDisplayLabel } from '../../../lib/modelLabel';
import type { ResolvedNodeBinding } from '../../../state/nodeBindingResolution';
import { ComposerModelPicker } from '../ComposerModelPicker';
import { effortFraction, resolveComposerReasoning } from '../composerReasoning';
import type { PaneMenuAnchor } from '../PaneComposerToolbarLeft';
import { RuntimeTargetButton, type RuntimeTarget } from '../pages/settings/RuntimeTarget';
import { SettingsRow, SettingsSection } from '../pages/settings/SettingsSection';
import { BotAvatar } from './BotAvatar';
import type { BotDraft, BotDraftErrors, BotWorkspaceOption } from './botDraft';
import { useBotRuntime } from './useBotRuntime';
import '../pages/Settings.css';
import './botForm.css';

type PickableShape = Exclude<BotShape, 'michi'>;
const SHAPES = BOT_SHAPES.filter((shape): shape is PickableShape => shape !== 'michi');
const SHAPE_LABELS: Record<PickableShape, string> = { hex: 'Hexagon', diamond: 'Diamond', triangle: 'Triangle', circle: 'Circle', square: 'Square' };
const COLOR_LABELS: Record<BotColor, string> = { c1: 'Color 1', c2: 'Color 2', c3: 'Color 3', c4: 'Color 4', c5: 'Color 5' };

interface BotFormFieldsProps {
  draft: BotDraft;
  onChange: (patch: Partial<BotDraft>) => void;
  errors: BotDraftErrors;
  /** The built-in Michi Bot: its name, shape and color are fixed, so their rows are left out. */
  builtin?: boolean;
  workspaces: readonly BotWorkspaceOption[];
  /** An existing Bot: the link to its ledger. */
  ledger?: { name: string; onOpen: () => void };
  /** While a save runs: the fields stay in view and take no input. */
  disabled?: boolean;
  /** Counts refused Saves or Creates: each one moves focus to the first field in error, which scrolls it into view. */
  refusals?: number;
}

/** A row's error, under its control. */
function FieldError({ id, text }: { id: string; text?: string }) {
  return text ? <p className="settings-row__note" id={id} role="alert">{text}</p> : null;
}

const invalid = (id: string, error?: string) => (error ? { 'aria-invalid': true, 'aria-describedby': `${id}-error` } : {});

/** The global picker edits only this form's profile; Save/Create persists it. */
function BotModelField({ id, runtime, onChange, error, disabled }: {
  id: string;
  runtime: BotDraft['runtime'];
  onChange: (patch: Partial<BotDraft>) => void;
  error?: string;
  disabled: boolean;
}) {
  const { status, defaultRuntime } = useBotRuntime();
  const [menu, setMenu] = React.useState<PaneMenuAnchor | null>(null);
  const catalog = useRuntimeCatalog({
    enabled: !!runtime.runtimeId, pickerOpen: !!menu, connectionId: LOCAL_BACKEND_CONNECTION_ID,
    runtime: runtime.runtimeId, provider: runtime.providerId,
  });
  const binding: ResolvedNodeBinding = {
    runtime: runtime.runtimeId, provider: runtime.providerId ?? undefined, model: runtime.modelId || undefined,
    reasoning: (runtime.reasoning ?? undefined) as ResolvedNodeBinding['reasoning'], source: 'global',
  };
  const effortFor = (model: ResolvedNodeBinding['model']) =>
    resolveComposerReasoning({ ...binding, model }, status, catalog.capabilities, catalog.models, catalog.providers);
  const effort = effortFor(binding.model);
  const target: RuntimeTarget = {
    runtimeId: binding.runtime, providerId: binding.provider, modelId: binding.model,
    ...(effort.adjustable && effort.value && { reasoning: effort.value }),
  };

  React.useEffect(() => {
    if (disabled) return;
    // Status may arrive after New Bot opens. Existing profiles always have a runtime.
    if (!runtime.runtimeId && defaultRuntime.runtimeId) {
      onChange({ runtime: defaultRuntime });
    } else if (runtime.runtimeId && !runtime.modelId) {
      const model = catalog.models.find((option) => option.isDefault) ?? catalog.models[0];
      if (model) onChange({ runtime: { ...runtime, modelId: model.id } });
    }
  }, [runtime, defaultRuntime, catalog.models, disabled, onChange]);

  const setProfile = (patch: Partial<BotDraft['runtime']>) => onChange({ runtime: { ...runtime, ...patch } });
  const saveModel = (modelId: string) => {
    const next = effortFor(modelId || undefined);
    const drop = !!runtime.reasoning && next.known && catalog.models.length > 0 && !next.levels.some((level) => level === runtime.reasoning);
    setProfile({ modelId, ...(drop && { reasoning: null }) });
  };

  return (
    <SettingsRow label="Model" labelId={id}
      control={<RuntimeTargetButton target={target} model={modelDisplayLabel(binding.runtime, binding.model, catalog.models)}
        effort={effort.adjustable ? effortFraction(effort.levels, effort.value) : undefined}
        open={!!menu && !disabled} labelledBy={id} emptyLabel="Pick a runtime" align="end" {...invalid(id, error)}
        onToggle={(anchor) => { if (!disabled) setMenu((open) => open ? null : anchor); }} />}>
      <FieldError id={`${id}-error`} text={error} />
      <AnimatePresence>{menu && !disabled && (
        <ComposerModelPicker anchor={menu} agentStatus={status} resolvedBinding={binding} catalogCapabilities={catalog.capabilities}
          providerModels={catalog.models} providers={catalog.providers} modelsLoading={catalog.loading} modelsWaiting={catalog.waiting} modelsError={catalog.error}
          onRetryModels={() => catalog.retry()} onClose={() => setMenu(null)}
          onSwitchRuntime={(runtimeId) => {
            if (runtimeId !== runtime.runtimeId) onChange({ runtime: {
              runtimeId, providerId: status?.providerByRuntime?.[runtimeId] ?? null,
              modelId: status?.modelByRuntime?.[runtimeId] ?? '', reasoning: null,
            } });
          }}
          onSaveProvider={(providerId) => setProfile({ providerId: providerId || null, modelId: '', reasoning: null })}
          onSaveModel={saveModel} onSaveReasoning={(reasoning) => setProfile({ reasoning })} />
      )}</AnimatePresence>
    </SettingsRow>
  );
}

/**
 * The fields of a Bot, shared by Bot settings and New Bot (UI10, UI11). Its
 * model changes only here, never in a chat (D1). Permissions and memory are
 * not settings (owner 2026-12-18): a Bot keeps the Trust it starts with
 * (outbound actions stay with the user), reads Michi Memory as any chat does,
 * and reads the other Bots' ledgers (D17).
 */
export function BotFormFields({ draft, onChange, errors, builtin = false, workspaces, ledger, disabled = false, refusals = 0 }: BotFormFieldsProps) {
  const id = React.useId();
  const fields = React.useRef<HTMLFieldSetElement>(null);
  React.useEffect(() => {
    if (refusals > 0) fields.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [refusals]);
  const field = (name: string) => `${id}-${name}`;

  return (
    <fieldset ref={fields} className="bot-form__fields" disabled={disabled}>
      <SettingsSection title="Profile">
        {!builtin && (
          <SettingsRow label="Name" labelFor={field('name')}
            control={<input id={field('name')} className="ui-input bot-form__text" value={draft.name} placeholder="Planner" autoComplete="off" spellCheck={false}
              {...invalid(field('name'), errors.name)} onChange={(event) => onChange({ name: event.target.value })} />}>
            <FieldError id={`${field('name')}-error`} text={errors.name} />
          </SettingsRow>
        )}
        {!builtin && (
          <SettingsRow label="Shape" labelId={field('shape')}
            control={(
              <div role="radiogroup" aria-labelledby={field('shape')} className="bot-pick">
                {SHAPES.map((shape) => (
                  <label key={shape} className="bot-pick__option">
                    <input type="radio" className="bot-pick__input" name={field('shape')} value={shape} aria-label={SHAPE_LABELS[shape]}
                      checked={draft.shape === shape} onChange={() => onChange({ shape })} />
                    <BotAvatar shape={shape} color={draft.color} />
                  </label>
                ))}
              </div>
            )} />
        )}
        {!builtin && (
          <SettingsRow label="Color" labelId={field('color')}
            control={(
              <div role="radiogroup" aria-labelledby={field('color')} className="bot-pick">
                {BOT_COLORS.map((color) => (
                  <label key={color} className="bot-pick__option">
                    <input type="radio" className="bot-pick__input" name={field('color')} value={color} aria-label={COLOR_LABELS[color]}
                      checked={draft.color === color} onChange={() => onChange({ color })} />
                    <BotAvatar shape="circle" color={color} size="sm" />
                  </label>
                ))}
              </div>
            )} />
        )}
        <SettingsRow label="Role" labelFor={field('role')}>
          <textarea id={field('role')} className="ui-input bot-form__area term-scrollbar" rows={3} value={draft.role}
            placeholder="What it owns and how it works" {...invalid(field('role'), errors.role)}
            onChange={(event) => onChange({ role: event.target.value })} />
          <FieldError id={`${field('role')}-error`} text={errors.role} />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title="Work">
        <BotModelField id={field('model')} runtime={draft.runtime} onChange={onChange} error={errors.model} disabled={disabled} />
        <SettingsRow label="Workspace" labelFor={field('workspace')} description="New tasks open here."
          control={(
            <select id={field('workspace')} className="ui-select settings-row__select" value={draft.defaultWorkspaceId} {...invalid(field('workspace'), errors.workspace)}
              onChange={(event) => onChange({ defaultWorkspaceId: event.target.value })}>
              {workspaces.length === 0 && <option value="">No workspace</option>}
              {workspaces.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
            </select>
          )}>
          <FieldError id={`${field('workspace')}-error`} text={errors.workspace} />
        </SettingsRow>
        {ledger && (
          <SettingsRow label="Ledger"
            control={<button type="button" className="settings-row__link" onClick={ledger.onOpen}>See {ledger.name}’s ledger ›</button>} />
        )}
      </SettingsSection>
    </fieldset>
  );
}
