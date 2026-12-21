import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useId } from 'react';
import { flushSync } from 'react-dom';
import { useIsPresent } from 'motion/react';
import { emptyModelPickerPreferences, modelPickerKey, resolveReasoningOptions,
  type ModelServiceTier, type ModelPickerIdentity, type ModelPickerPreferences } from 'michi-shared';
import type { AgentCapabilities, AgentModelInfo, AgentProviderInfo, AgentReasoning, AgentStatus } from '../../services/api';
import type { ResolvedNodeBinding } from '../../state/nodeBindingResolution';
import { measureSurface, PopoverSurface, HoverTip } from '../ui/Popover';
import { BottomSheet } from '../ui/BottomSheet';
import { pickMenuSide, useAnchoredPosition } from '../ui/useAnchoredPosition';
import { useBackLayer } from '../../lib/backStack';
import { BoltIcon, CheckIcon, ChevronLeftIcon, ChevronRightIcon, RetryIcon, ClaudeMarkIcon, OpenAIMarkIcon,
  KiroMarkIcon, GeminiMarkIcon, CpuIcon, type IconComponent } from './icons';
import { Star, ImageOff, Network, Server, Waves, Search } from 'lucide-react';
import { EffortGauge } from './EffortGauge';
import { REASONING_LABELS, composerMenuBelowEdge, type PaneMenuAnchor } from './PaneComposerToolbarLeft';
import { resolveComposerModel } from './composerReasoning';
import { isImeComposing } from '../../lib/ime';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { touchTypingField, visibleHeightOf } from '../../hooks/useKeyboardInset';
import { useModelPickerCatalogs, type PickerGroup } from './useModelPickerCatalogs';
import { favoriteSlots, nearestModelEffort } from './modelPickerState';
import { fetchModelPickerData, saveModelPickerPreferences } from '../../services/api/modelPicker';
import './ComposerModelPicker.css';

type SelectionHandler<T> = (value: T) => void | Promise<void>;
/** A chat's Ultracode choice and the live session's report of it. */
export interface ComposerUltracode {
  enabled: boolean;
  /** False when the live session cannot run it (its model or setup); unknown when absent. */
  available?: boolean;
}

/** What the Ultracode switch says under its label. */
function ultracodeNote(ultracode: ComposerUltracode): string {
  if (ultracode.available === false) return ultracode.enabled
    ? 'On, but this model or setup cannot run it'
    : 'Not available with this model or setup';
  return 'A multi-agent workflow for each task. Uses many more tokens.';
}

/**
 * A speed tier's switch (AgentModelInfo.serviceTiers). Like Ultracode's, it
 * shows its pick until the chat's tier arrives with it; a failed last save
 * returns it.
 */
function ServiceTierSwitch({ tier, on, disabled, onToggle }: {
  tier: ModelServiceTier;
  on: boolean;
  disabled: boolean;
  onToggle: (next: boolean) => Promise<boolean>;
}) {
  const [pending, setPending] = useState<boolean | null>(null);
  const saves = useRef(0);
  const onRef = useRef(on);
  const mounted = useRef(true);
  useLayoutEffect(() => { onRef.current = on; });
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useLayoutEffect(() => {
    if (saves.current === 0 && pending === on) setPending(null);
  }, [on, pending]);
  const toggle = () => {
    const next = !(pending ?? on);
    saves.current += 1;
    setPending(next);
    void onToggle(next).then((saved) => {
      saves.current -= 1;
      if (!mounted.current || saves.current > 0) return;
      setPending((shown) => !saved || shown === onRef.current ? null : shown);
    });
  };
  // The bolt the model button shows while a tier is on.
  return <PickerSwitchRow glyph={BoltIcon} name={tier.name} caption={tier.description} checked={pending ?? on} disabled={disabled} onClick={toggle} />;
}

/**
 * A picker row that is itself the switch: the glyph the model button shows
 * for it, if any, its name and caption, then the shared Switch track
 * (index.css .ui-switch).
 */
function PickerSwitchRow({ glyph: Glyph, name, caption, checked, disabled, unavailable, onClick }: {
  glyph?: IconComponent;
  name: string;
  caption?: string;
  checked: boolean;
  disabled: boolean;
  unavailable?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" role="switch" aria-checked={checked} disabled={disabled}
      className="composer-picker-row composer-picker-switch" data-unavailable={unavailable || undefined} onClick={onClick}>
      {Glyph && <Glyph className="composer-picker-glyph" />}
      <span className="composer-picker-copy">
        <span className="composer-picker-value">{name}</span>
        {caption && <span className="composer-picker-caption">{caption}</span>}
      </span>
      <span className="ui-switch" aria-hidden="true"><span className="ui-switch__knob" /></span>
    </button>
  );
}

export interface ComposerModelPickerProps {
  anchor: PaneMenuAnchor;
  zIndex?: React.CSSProperties['zIndex'];
  /** Backend owning this composer; defaults to the active backend. */
  connectionId?: string;
  /** The model producing the current reply, separate from the next-message choice. */
  runningModel?: ModelPickerIdentity;
  /** The chat's own model and effort, without a queued change; picking it again keeps that effort. */
  savedBinding?: ResolvedNodeBinding;
  agentStatus: AgentStatus | null;
  resolvedBinding: ResolvedNodeBinding;
  catalogCapabilities: AgentCapabilities | null;
  providerModels: readonly AgentModelInfo[];
  providers?: readonly AgentProviderInfo[];
  modelsLoading: boolean;
  modelsWaiting?: boolean;
  modelsError: string | null;
  onSwitchRuntime: SelectionHandler<string>;
  onSaveProvider?: SelectionHandler<string>;
  onSaveModel: SelectionHandler<string>;
  onSaveReasoning: SelectionHandler<AgentReasoning>;
  onRetryModels: () => void;
  onClose: () => void;
  /** The chat's Ultracode choice; offered when the runtime has it (capabilities.ultracode). */
  ultracode?: ComposerUltracode;
  onSaveUltracode?: SelectionHandler<boolean>;
  /** The chat's speed tier (null: standard); offered for the tiers its model lists. */
  serviceTier?: string | null;
  onSaveServiceTier?: SelectionHandler<string | null>;
}

interface PickerModel extends ModelPickerIdentity { info: AgentModelInfo; group: PickerGroup }
const identity = (m: ModelPickerIdentity): ModelPickerIdentity => ({ runtime: m.runtime, provider: m.provider, model: m.model });
export function ModelIcon({ runtime, provider }: { runtime: string; provider?: string }) {
  const Icon = runtime === 'claude' ? ClaudeMarkIcon : runtime === 'codex' ? OpenAIMarkIcon
    : runtime === 'kiro' || runtime === 'crew' ? KiroMarkIcon : provider === 'google' ? GeminiMarkIcon
      : provider === 'anthropic' ? ClaudeMarkIcon : provider === 'openai' ? OpenAIMarkIcon
        : provider === 'deepseek' ? Waves : provider === 'openrouter' ? Network
          : provider === 'openai-compatible' ? Server : CpuIcon;
  return <span className="composer-picker-mark" data-runtime={runtime} data-provider={provider}><Icon size={16} /></span>;
}

export function ComposerModelPicker(props: ComposerModelPickerProps) {
  const { anchor, resolvedBinding, agentStatus } = props;
  const { groups, scope, ownerScope } = useModelPickerCatalogs(props);
  const activeOwnerScope = useRef(ownerScope);
  activeOwnerScope.current = ownerScope;
  const phone = usePhoneLayout();
  const listId = useId();
  const providerRows = useRef({ scope: ownerScope, ids: new Map<string, string[]>() });
  if (providerRows.current.scope !== ownerScope) providerRows.current = { scope: ownerScope, ids: new Map() };
  const rowId = (m: ModelPickerIdentity, favorite = false) => `${listId}-${favorite ? 'favorite' : 'model'}-${encodeURIComponent(modelPickerKey(m)).replace(/[^A-Za-z0-9_-]/g, (c) => `_${c.charCodeAt(0).toString(16)}`)}`;
  const present = useIsPresent();
  const [typingField] = useState(() => phone ? touchTypingField() : null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const indexRef = useRef<HTMLDivElement>(null);
  const propsRef = useRef(props);
  const mounted = useRef(true);
  const queue = useRef(Promise.resolve());
  const isLive = () => mounted.current && activeOwnerScope.current === ownerScope;
  const savingCount = useRef(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [activeGroup, setActiveGroup] = useState('favorites');
  const [indexEdges, setIndexEdges] = useState({ left: false, right: false });
  const [phoneEffort, setPhoneEffort] = useState(false);
  const [effortChanged, setEffortChanged] = useState(false);
  const [previewEffort, setPreviewEffort] = useState<AgentReasoning>();
  const [preferences, setPreferences] = useState<ModelPickerPreferences>(emptyModelPickerPreferences);
  const prefRef = useRef(preferences);
  const [favoritesReady, setFavoritesReady] = useState(false);
  const [favoritesError, setFavoritesError] = useState(false);
  const frozenSlots = useRef<Array<ModelPickerIdentity | null> | null>(null);
  const [slots, setSlots] = useState<Array<ModelPickerIdentity | null>>([]);
  const [usage, setUsage] = useState<ModelPickerIdentity[]>([]);
  const [preferenceRevision, setPreferenceRevision] = useState(0);
  const [ultracodePending, setUltracodePending] = useState<boolean | null>(null);
  const [position, setPosition] = useState({ left: anchor.x, top: anchor.y, maxHeight: 420 });
  const bindingHasProvider = props.catalogCapabilities?.providerModels
    ?? (resolvedBinding.runtime === agentStatus?.runtime ? agentStatus.capabilities.providerModels : resolvedBinding.runtime === 'pi');
  const selectedInitial = { runtime: resolvedBinding.runtime, provider: bindingHasProvider ? resolvedBinding.provider : undefined,
    model: resolvedBinding.model ?? resolveComposerModel(resolvedBinding, agentStatus, props.providerModels, props.providers)?.id ?? '' };
  const selected = useRef<ModelPickerIdentity>(selectedInitial);
  const [selectedKey, setSelectedKey] = useState(modelPickerKey(selectedInitial));
  const [highlight, setHighlight] = useState(modelPickerKey(selectedInitial));
  const aimTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const clearAim = useCallback(() => { if (aimTimer.current) clearTimeout(aimTimer.current); aimTimer.current = null; }, []);
  useLayoutEffect(() => { propsRef.current = props; prefRef.current = preferences; });
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; clearAim(); }; }, [clearAim]);
  useEffect(() => {
    if (!savingCount.current) {
      selected.current = selectedInitial;
      setSelectedKey(modelPickerKey(selectedInitial));
    }
  }, [selectedInitial.runtime, selectedInitial.provider, selectedInitial.model]); // selection is acknowledged by the parent

  useEffect(() => {
    let alive = true;
    frozenSlots.current = null;
    setSlots([]);
    setPreferences(emptyModelPickerPreferences());
    setFavoritesReady(false);
    setFavoritesError(false);
    void fetchModelPickerData(scope.base).then(data => {
      if (!alive) return;
      prefRef.current = data.preferences;
      setPreferences(data.preferences);
      setUsage(data.usage);
      setFavoritesReady(true);
    }, () => { if (alive) { setFavoritesError(true); setFavoritesReady(true); } });
    return () => { alive = false; };
  }, [ownerScope, preferenceRevision]);

  const allModels: PickerModel[] = groups.flatMap(group => group.models.map(info => ({ runtime: group.runtime, provider: group.provider, model: info.id, info, group })));
  const currentGroup = groups.find(g => g.runtime === selected.current.runtime && g.provider === selected.current.provider)
    ?? groups.find(g => g.runtime === selected.current.runtime && !g.provider);
  if (currentGroup && selected.current.model && !allModels.some(m => modelPickerKey(m) === modelPickerKey(selected.current))) {
    allModels.push({ ...selected.current, info: { id: selected.current.model, label: selected.current.model }, group: currentGroup });
  }
  const catalogSignature = allModels.map(modelPickerKey).join('|');
  const anyLoading = groups.some(g => g.loading);
  useEffect(() => {
    if (!favoritesReady || frozenSlots.current || anyLoading) return;
    const next = favoriteSlots(prefRef.current.pins, usage, prefRef.current.slots, new Set(allModels.map(modelPickerKey)));
    frozenSlots.current = next;
    setSlots(next);
    if (JSON.stringify(next) !== JSON.stringify(prefRef.current.slots)) {
      void saveModelPickerPreferences(scope.base, { slots: next }).catch(() => { if (mounted.current) setError('Couldn’t save favorite shortcuts'); });
    }
  }, [favoritesReady, anyLoading, catalogSignature, usage, scope.base]);
  const byKey = new Map(allModels.map(m => [modelPickerKey(m), m]));
  const needle = query.trim().toLowerCase();
  const matches = (m: PickerModel) => `${m.info.label ?? ''} ${m.model} ${m.info.description ?? ''} ${m.group.label}`.toLowerCase().includes(needle);
  const favorites = slots.flatMap(m => m && byKey.get(modelPickerKey(m)) ? [byKey.get(modelPickerKey(m))!] : []).filter(matches);
  const displayedGroups = groups.map(group => ({ group, models: allModels.filter(m => m.group.id === group.id && matches(m)) }));
  const visibleModels = (group: PickerGroup, models: PickerModel[]) => {
    if (phone || needle || group.provider !== 'openrouter') return models;
    const current = models.find(m => modelPickerKey(m) === selectedKey);
    let ids = providerRows.current.ids.get(group.id);
    if (!ids && models.length) {
      ids = models.slice(0, 5).map(modelPickerKey);
      if (current && !ids.includes(selectedKey)) ids[ids.length - 1] = selectedKey;
      providerRows.current.ids.set(group.id, ids);
    } else if (ids && current && !ids.includes(selectedKey)) ids.push(selectedKey);
    const available = new Map(models.map(m => [modelPickerKey(m), m]));
    return (ids ?? []).flatMap(key => available.get(key) ? [available.get(key)!] : []);
  };
  const navigationRows = [...favorites.filter(m => m.group.providerInfo?.hasKey !== false), ...displayedGroups.flatMap(({ group, models }) => group.providerInfo?.hasKey === false ? [] : visibleModels(group, models))];
  const navigationKeys = new Set<string>();
  const navigable = navigationRows.filter(m => { const key = modelPickerKey(m); if (navigationKeys.has(key)) return false; navigationKeys.add(key); return true; });
  const highlighted = navigable.find(m => modelPickerKey(m) === highlight) ?? navigable[0];
  const levelsOf = (m: PickerModel) => resolveReasoningOptions(m.group.capabilities, m.info, m.group.providerInfo).levels;
  const saved = props.savedBinding;
  const savedKey = saved?.model ? modelPickerKey({ runtime: saved.runtime, provider: bindingHasProvider ? saved.provider : undefined, model: saved.model }) : undefined;
  const savedEffort = (m: PickerModel) => (savedKey === modelPickerKey(m) ? saved?.reasoning ?? undefined : undefined);
  // 05A: a model's own effort first; the chat's running effort is its own here.
  const remembered = (m: PickerModel) => nearestModelEffort(levelsOf(m), savedEffort(m) ?? preferences.efforts[modelPickerKey(m)]
    ?? preferences.efforts[selectedKey] ?? resolvedBinding.reasoning);
  const levels = highlighted ? levelsOf(highlighted) : [];
  const effort = effortChanged && previewEffort && levels.includes(previewEffort) ? previewEffort : highlighted ? remembered(highlighted) : undefined;

  const dismiss = useCallback(() => {
    clearAim();
    // The opener kept the composer's focus on pointer-down. Restore that field,
    // falling back to the trigger for keyboard and non-composer callers.
    const target = typingField ?? anchor.trigger?.closest('.terminal-composer')?.querySelector<HTMLElement>('textarea, [contenteditable="true"]') ?? anchor.trigger;
    target?.focus({ preventScroll: true });
    propsRef.current.onClose();
  }, [anchor.trigger, typingField, clearAim]);
  useBackLayer(present && !phone, { back: dismiss });
  useLayoutEffect(() => {
    if (typingField || phone) return;
    searchRef.current?.focus({ preventScroll: true });
  }, [typingField, phone]);
  useEffect(() => {
    if (!present || phone) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !surfaceRef.current?.contains(event.target) && !anchor.trigger?.contains(event.target)) dismiss();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isImeComposing(event)) return;
      event.preventDefault(); event.stopImmediatePropagation(); dismiss();
    };
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', escape, true);
    return () => { document.removeEventListener('pointerdown', outside, true); window.removeEventListener('keydown', escape, true); };
  }, [present, phone, anchor.trigger, dismiss]);
  useAnchoredPosition({ anchor: phone ? null : anchor.trigger ?? null, surfaceRef,
    dependencies: [phone, anchor, groups.length, favorites.length, !!error], measure: () => {
      if (phone || !surfaceRef.current) return;
      const rect = measureSurface(surfaceRef.current);
      const trigger = anchor.trigger?.getBoundingClientRect();
      const vp = window.visualViewport;
      const topEdge = vp?.offsetTop ?? 0, leftEdge = vp?.offsetLeft ?? 0;
      const height = vp ? visibleHeightOf(vp) : window.innerHeight, width = vp?.width ?? window.innerWidth;
      const above = (trigger?.top ?? anchor.anchorBottom ?? anchor.y) - 6;
      const below = anchor.trigger ? composerMenuBelowEdge(anchor.trigger) : anchor.y;
      const side = pickMenuSide({ aboveSpace: above - topEdge - 8, belowSpace: topEdge + height - below - 8, wanted: 420, preferBelow: anchor.preferBelow });
      const maxHeight = Math.max(80, Math.min(420, side === 'above' ? above - topEdge - 8 : topEdge + height - below - 8));
      const next = { left: Math.max(leftEdge + 8, Math.min(anchor.align === 'end' ? (trigger?.right ?? anchor.x) - rect.width : trigger?.left ?? anchor.x, leftEdge + width - rect.width - 8)),
        top: Math.max(topEdge + 8, side === 'above' ? above - Math.min(rect.height, maxHeight) : below), maxHeight };
      setPosition(prev => JSON.stringify(prev) === JSON.stringify(next) ? prev : next);
    } });

  // Serialize mutations across model/effort/tier controls, retaining error and focus.
  const save = (action: () => void | Promise<void>, close = false): Promise<boolean> => {
    if (!present) return Promise.resolve(false);
    savingCount.current++;
    setSaving(true); setError(null);
    const task = queue.current.then(async () => {
      try {
        if (!isLive()) return false;
        await action(); if (close && isLive()) dismiss(); return true;
      }
      catch (e) {
        if (isLive()) {
          const p = propsRef.current;
          const model = p.resolvedBinding.model ?? resolveComposerModel(p.resolvedBinding, p.agentStatus, p.providerModels, p.providers)?.id;
          if (model) { selected.current = { runtime: p.resolvedBinding.runtime, provider: (p.catalogCapabilities?.providerModels ?? p.agentStatus?.capabilities.providerModels) ? p.resolvedBinding.provider : undefined, model }; setSelectedKey(modelPickerKey(selected.current)); }
          setError(e instanceof Error ? e.message : 'Couldn’t save selection');
        }
        return false;
      }
      finally { savingCount.current--; if (mounted.current && !savingCount.current) setSaving(false); }
    });
    queue.current = task.then(() => {});
    return task;
  };
  useLayoutEffect(() => { if (ultracodePending === props.ultracode?.enabled) setUltracodePending(null); }, [ultracodePending, props.ultracode?.enabled]);
  const applyModel = async (m: PickerModel, chosenEffort?: AgentReasoning) => {
    const previous = selected.current;
    const call = async (action: () => void | Promise<void>) => {
      let result: void | Promise<void> = undefined;
      flushSync(() => { result = action(); });
      await result;
      if (!isLive()) throw new Error('Model picker changed');
    };
    if (m.runtime !== previous.runtime) await call(() => propsRef.current.onSwitchRuntime(m.runtime));
    if (m.provider && (m.runtime !== previous.runtime || m.provider !== previous.provider)) {
      if (!propsRef.current.onSaveProvider) throw new Error('Provider selection is unavailable');
      await call(() => propsRef.current.onSaveProvider!(m.provider!));
    }
    if (m.model && modelPickerKey(m) !== modelPickerKey(previous)) await call(() => propsRef.current.onSaveModel(m.model));
    selected.current = identity(m);
    if (isLive()) setSelectedKey(modelPickerKey(m));
    const nextEffort = chosenEffort ?? remembered(m);
    // Back on the chat's own model, the model pick alone drops the queued change and its effort.
    const restoresSaved = !chosenEffort && nextEffort !== undefined && nextEffort === savedEffort(m);
    if (nextEffort && !restoresSaved && (chosenEffort || modelPickerKey(m) !== modelPickerKey(previous))) await call(() => propsRef.current.onSaveReasoning(nextEffort));
    if (nextEffort) {
      const next = await saveModelPickerPreferences(scope.base, { effort: { model: identity(m), level: nextEffort } });
      if (isLive()) { prefRef.current = next; setPreferences(next); }
    }
  };
  const selectModel = (m: PickerModel, chosenEffort?: AgentReasoning, close = false) => {
    clearAim(); setHighlight(modelPickerKey(m));
    setEffortChanged(false); setPreviewEffort(undefined);
    void save(() => applyModel(m, chosenEffort), close);
  };
  const focusModel = (m: PickerModel) => { clearAim(); setHighlight(modelPickerKey(m)); setEffortChanged(false); setPreviewEffort(undefined); };
  const keyboard = (event: React.KeyboardEvent) => {
    event.stopPropagation();
    if (isImeComposing(event)) return;
    if ((event.metaKey || event.ctrlKey) && /^[1-5]$/.test(event.key)) {
      const m = slots[Number(event.key) - 1]; const found = m && byKey.get(modelPickerKey(m));
      if (found && found.group.providerInfo?.hasKey !== false) { event.preventDefault(); selectModel(found, undefined, true); } return;
    }
    if (event.key === 'Tab' && !phone) { dismiss(); return; }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!navigable.length) return;
      event.preventDefault();
      const at = navigable.findIndex(m => modelPickerKey(m) === modelPickerKey(highlighted!));
      const next = navigable[(at + (event.key === 'ArrowDown' ? 1 : -1) + navigable.length) % navigable.length];
      focusModel(next);
      const row = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-model-key]') ?? []).find(el => el.dataset.modelKey === modelPickerKey(next));
      if (event.target !== searchRef.current && !typingField) row?.focus({ preventScroll: true });
      row?.scrollIntoView?.({ block: 'nearest' });
    } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && highlighted && levels.length) {
      event.preventDefault(); clearAim();
      const i = levels.indexOf(effort!);
      setPreviewEffort(levels[Math.max(0, Math.min(levels.length - 1, i + (event.key === 'ArrowRight' ? 1 : -1)))]);
      setEffortChanged(true);
    } else if (event.key === 'Enter' && highlighted && (effortChanged || event.target === searchRef.current || (event.target as HTMLElement).hasAttribute('data-model-key'))) {
      event.preventDefault(); selectModel(highlighted, effortChanged ? effort : undefined, effortChanged);
    }
  };

  useEffect(() => {
    const index = indexRef.current;
    if (!index) return;
    const measure = () => setIndexEdges({ left: index.scrollLeft > 1, right: index.scrollLeft + index.clientWidth < index.scrollWidth - 1 });
    const wheel = (e: WheelEvent) => {
      if (index.scrollWidth <= index.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault(); index.scrollLeft += e.deltaY; measure();
    };
    measure();
    index.addEventListener('wheel', wheel, { passive: false });
    index.addEventListener('scroll', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(index);
    return () => { index.removeEventListener('wheel', wheel); index.removeEventListener('scroll', measure); observer?.disconnect(); };
  }, [groups.length, phoneEffort]);

  const pinned = new Set(preferences.pins.map(modelPickerKey));
  const row = (m: PickerModel, favorite = false) => {
    const key = modelPickerKey(m), name = m.info.label || m.model;
    const slot = slots.findIndex(s => s && modelPickerKey(s) === key);
    const unavailable = m.group.providerInfo?.hasKey === false;
    return <div className="composer-picker-model" data-highlighted={highlighted && modelPickerKey(highlighted) === key || undefined} key={key}
      onPointerEnter={e => {
        if (e.pointerType === 'touch' || unavailable) return;
        clearAim();
        if (e.clientX > pointer.current.x + 2) aimTimer.current = setTimeout(() => focusModel(m), 200);
        else focusModel(m);
      }}>
      <button type="button" role="menuitemradio" aria-checked={selectedKey === key} aria-label={name} aria-description={m.info.imageInput === false ? 'No images' : undefined} disabled={unavailable}
        id={rowId(m, favorite)} data-model-key={key} className="composer-picker-model-select" onFocus={() => focusModel(m)} onClick={() => selectModel(m)}>
        {favorite ? <ModelIcon runtime={m.runtime} provider={m.provider} /> : <span className="composer-picker-indent" />}
        <span className="composer-picker-model-name">{name}</span>
        {m.info.imageInput === false && <span className="composer-picker-no-images" title="No images" aria-label="No images"><ImageOff size={13} /></span>}
        {props.runningModel && modelPickerKey(props.runningModel) === key && <span role="status" aria-label="Replying with this model" className="composer-picker-running" />}
      </button>
      <HoverTip label={pinned.has(key) ? `Unpin ${name}` : `Pin ${name}`}>
        <button type="button" className="composer-picker-pin" aria-label={`${pinned.has(key) ? 'Unpin' : 'Pin'} ${name}`}
          aria-pressed={pinned.has(key)} disabled={!m.model || !favoritesReady || favoritesError} onClick={() => void save(async () => {
            const current = prefRef.current.pins;
            const pins = current.some(p => modelPickerKey(p) === key) ? current.filter(p => modelPickerKey(p) !== key) : [...current, identity(m)];
            const next = await saveModelPickerPreferences(scope.base, { pins });
            if (isLive()) { prefRef.current = next; setPreferences(next); }
          })}>
          <Star size={13} fill={pinned.has(key) ? 'currentColor' : 'none'} />
        </button>
      </HoverTip>
      {!phone && <span className="composer-picker-shortcut">{slot >= 0 ? `⌘${slot + 1}` : ''}</span>}
      {phone && (levelsOf(m).length > 0 || !!m.info.serviceTiers?.length || !!m.group.capabilities?.ultracode) && <button type="button" className="composer-picker-phone-effort" aria-label={`Effort for ${name}`} onClick={() => { focusModel(m); setPhoneEffort(true); }}>
        {remembered(m) ? REASONING_LABELS[remembered(m)!] : ''}<ChevronRightIcon size={14} />
      </button>}
      <span className="composer-picker-check michi-menu-glyph" aria-hidden="true">{selectedKey === key && <CheckIcon size={14} />}</span>
    </div>;
  };
  const extrasModel = phone ? highlighted : byKey.get(selectedKey);
  const tiers = props.serviceTier !== undefined && props.onSaveServiceTier ? extrasModel?.info.serviceTiers ?? [] : [];
  const showUltracode = !!(extrasModel?.group.capabilities?.ultracode && props.ultracode && props.onSaveUltracode);
  const extras = (showUltracode || tiers.length > 0) && <div className="composer-picker-footer">
    {showUltracode && <HoverTip label={ultracodeNote(props.ultracode!)}><span className="composer-picker-switch-wrap">
      <PickerSwitchRow name="Ultracode" checked={ultracodePending ?? props.ultracode!.enabled} disabled={false}
        unavailable={props.ultracode!.available === false} onClick={() => {
          const next = !(ultracodePending ?? props.ultracode!.enabled); setUltracodePending(next);
          void save(async () => { if (phone && highlighted) await applyModel(highlighted); await propsRef.current.onSaveUltracode?.(next); }).then(ok => { if (!ok) setUltracodePending(null); });
        }} />
    </span></HoverTip>}
    {tiers.map(tier => <ServiceTierSwitch key={tier.id} tier={tier} on={props.serviceTier === tier.id} disabled={false}
      onToggle={next => save(async () => { if (phone && highlighted) await applyModel(highlighted); await propsRef.current.onSaveServiceTier?.(next ? tier.id : null); })} />)}
  </div>;
  const effortColumn = <aside className="composer-picker-effort" aria-label="Thinking effort" onPointerEnter={clearAim}>
    {phone && <button type="button" className="composer-picker-back" onClick={() => setPhoneEffort(false)}><ChevronLeftIcon size={16} />Models</button>}
    <div className="composer-picker-effort-model">{highlighted?.info.label || highlighted?.model || 'Thinking effort'}</div>
    <div role="menu" aria-label="Effort levels">
      {levels.map((level, i) => <button type="button" role="menuitemradio" key={level} aria-checked={effort === level}
        className="composer-picker-effort-level" disabled={highlighted?.group.providerInfo?.hasKey === false} onClick={() => highlighted && selectModel(highlighted, level, true)}>
        <EffortGauge value={levels.length > 1 ? i / (levels.length - 1) : 0} /><span>{REASONING_LABELS[level]}</span>
        <span className="composer-picker-check">{effort === level && <CheckIcon size={12} />}</span>
      </button>)}
    </div>
    {phone && extras}
  </aside>;
  const content = <div className="composer-picker-body" aria-busy={saving} onKeyDown={keyboard}
    onMouseDown={e => { e.stopPropagation(); if (typingField) e.preventDefault(); }} onClick={e => e.stopPropagation()}
    onPointerMove={e => { pointer.current = { x: e.clientX, y: e.clientY }; }}>
    <div className="composer-picker-columns">
      {(!phone || !phoneEffort) && <div className="composer-picker-main">
        {!phone && <div className="michi-menu-search"><Search size={14} aria-hidden="true" className="composer-picker-search-icon" /><input ref={searchRef} type="search" aria-label="Search models" aria-controls={listId} aria-activedescendant={highlighted ? rowId(highlighted, favorites.some(m => modelPickerKey(m) === modelPickerKey(highlighted))) : undefined} placeholder="Search models" value={query} onChange={e => { setQuery(e.target.value); setEffortChanged(false); }} /></div>}
        <div ref={indexRef} className="composer-picker-index" aria-label="Model groups" data-fade-left={indexEdges.left || undefined} data-fade-right={indexEdges.right || undefined}>
          {(() => { const entries = [{ id: 'favorites', label: 'Favorites', runtime: '' }, ...groups];
            const button = (g: (typeof entries)[number]) => <HoverTip key={g.id} label={g.label}>
            <button type="button" aria-label={g.label} aria-pressed={activeGroup === g.id} className="composer-picker-index-button"
              onClick={() => {
                const section = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-group]') ?? []).find(el => el.dataset.group === g.id);
                if (listRef.current && section) listRef.current.scrollTop = section.offsetTop - listRef.current.offsetTop;
                setActiveGroup(g.id);
              }}>{g.id === 'favorites' ? <Star size={16} /> : <ModelIcon runtime={g.runtime} provider={'provider' in g ? g.provider : undefined} />}</button>
          </HoverTip>;
            const firstPi = entries.findIndex(g => g.runtime === 'pi');
            if (firstPi < 0) return entries.map(button);
            // Pi's providers share one light background so they read as one runtime.
            return [...entries.slice(0, firstPi).map(button),
              <span key="pi" className="composer-picker-index-pi">{entries.filter(g => g.runtime === 'pi').map(button)}</span>,
              ...entries.slice(firstPi).filter(g => g.runtime !== 'pi').map(button)]; })()}
        </div>
        <div ref={listRef} id={listId} role="menu" aria-label="Models" className="composer-picker-content" onScroll={() => {
          const list = listRef.current; if (!list) return;
          const sections = [...list.querySelectorAll<HTMLElement>('[data-group]')];
          const current = sections.filter(s => s.getBoundingClientRect().top <= list.getBoundingClientRect().top + 32).at(-1);
          if (current?.dataset.group) setActiveGroup(current.dataset.group);
        }}>
          <section role="group" aria-label="Favorites" data-group="favorites"><header className="composer-picker-group-header"><span className="composer-picker-group-title"><Star size={13} aria-hidden="true" />Favorites</span>
            {favoritesError && <button type="button" className="composer-picker-icon" aria-label="Retry favorites" onClick={() => setPreferenceRevision(v => v + 1)}><RetryIcon size={14} /></button>}
          </header>{favorites.map(m => row(m, true))}
            {!favorites.length && <p className="composer-picker-status">{favoritesError ? 'Couldn’t load favorites' : favoritesReady ? 'Pin models to keep them here' : 'Loading favorites…'}</p>}
          </section>
          {displayedGroups.filter(({ group, models }) => !needle || models.length || group.loading || group.error).map(({ group, models }) => <section role="group" aria-label={group.label} data-group={group.id} key={group.id}>
            <header className="composer-picker-group-header"><span className="composer-picker-group-title"><ModelIcon runtime={group.runtime} provider={group.provider} />{group.label}</span>
              {group.loading && <span role="status">{group.waiting ? 'Still loading' : 'Loading'}</span>}
              {group.error && <span className="composer-picker-group-error">Couldn't load models</span>}
              {group.error && <HoverTip label={group.error}><button type="button" className="composer-picker-icon" aria-label={`Retry ${group.label}`} onClick={group.retry}><RetryIcon size={14} /></button></HoverTip>}
            </header>
            {group.providerInfo?.hasKey === false && <p className="composer-picker-status">No API key</p>}
            {visibleModels(group, models).map(m => row(m))}
            {!phone && !needle && group.provider === 'openrouter' && models.length > 5 && <p className="composer-picker-status">{phone ? 'More models in Settings' : 'Search for more models'}</p>}
            {group.loading && <div className="composer-picker-skeletons" aria-label={`Loading ${group.label}`}><span /><span /></div>}
            {!models.length && !group.loading && <p className="composer-picker-status">{group.error || 'No models available'}</p>}
          </section>)}
          {needle && !navigable.length && <p role="status" className="composer-picker-status">No matching models</p>}
        </div>
      </div>}
      {(!phone || phoneEffort) && effortColumn}
    </div>
    {!phone && extras}
    {error && <div role="alert" className="composer-picker-status composer-picker-error">{error}</div>}
  </div>;
  if (phone) return <BottomSheet open={present} onClose={dismiss} aria-label="Model settings" preserveFocus={!!typingField}>
    <div ref={surfaceRef} className="composer-picker composer-picker-phone">{content}</div>
  </BottomSheet>;
  return <PopoverSurface ref={surfaceRef} menuKind="composer" zIndex={props.zIndex} left={position.left} top={position.top} width={420} maxWidth="calc(100vw - 16px)" maxHeight={position.maxHeight}
    role="dialog" aria-label="Model settings" escapeLayer="over" className="composer-picker" style={{ height: position.maxHeight, overflow: 'hidden' }}>{content}</PopoverSurface>;
}
