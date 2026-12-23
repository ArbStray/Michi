import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useId } from 'react';
import { flushSync } from 'react-dom';
import { useIsPresent } from 'motion/react';
import { emptyModelPickerPreferences, modelPickerKey, resolveReasoningOptions,
  type ModelServiceTier, type ModelPickerIdentity, type ModelPickerPreferences } from 'michi-shared';
import type { AgentCapabilities, AgentModelInfo, AgentProviderInfo, AgentReasoning, AgentStatus } from '../../services/api';
import type { ResolvedNodeBinding } from '../../state/nodeBindingResolution';
import { measureSurface, PopoverSurface, HoverTip } from '../ui/Popover';
import { pickMenuSide, useAnchoredPosition } from '../ui/useAnchoredPosition';
import { useBackLayer } from '../../lib/backStack';
import { CheckIcon, RetryIcon, ClaudeMarkIcon, OpenAIMarkIcon,
  KiroMarkIcon, GeminiMarkIcon, CpuIcon, ImageOffIcon, NetworkIcon, SearchIcon, ServerIcon, StarIcon, WavesIcon } from './icons';
import { REASONING_LABELS, composerMenuBelowEdge, type PaneMenuAnchor } from './PaneComposerToolbarLeft';
import { resolveComposerModel } from './composerReasoning';
import { isImeComposing } from '../../lib/ime';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { visibleHeightOf } from '../../hooks/useKeyboardInset';
import { useModelPickerCatalogs, type PickerGroup } from './useModelPickerCatalogs';
import { favoriteSlots, nearestModelEffort, splitModelLabel } from './modelPickerState';
import { fetchModelPickerData, saveModelPickerPreferences } from '../../services/api/modelPicker';
import { PhoneModelPicker } from './PhoneModelPicker';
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
  return <PickerSwitchRow name={tier.name} caption={tier.description} checked={pending ?? on} disabled={disabled} onClick={toggle} />;
}

/**
 * A picker row that is itself the switch: its name and caption, then the
 * shared Switch track (index.css .ui-switch).
 */
function PickerSwitchRow({ name, caption, checked, disabled, unavailable, onClick }: {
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
/** Whose model it is. A maker without a drawn mark shows `label`'s initial. */
export function ModelIcon({ runtime, provider, label }: { runtime: string; provider?: string; label?: string }) {
  const Icon = runtime === 'claude' ? ClaudeMarkIcon : runtime === 'codex' ? OpenAIMarkIcon
    : runtime === 'kiro' || runtime === 'crew' ? KiroMarkIcon : provider === 'google' ? GeminiMarkIcon
      : provider === 'anthropic' ? ClaudeMarkIcon : provider === 'openai' ? OpenAIMarkIcon
        : provider === 'deepseek' ? WavesIcon : provider === 'openrouter' ? NetworkIcon
          : provider === 'openai-compatible' ? ServerIcon : undefined;
  const drawn = Icon ?? (!label || runtime === 'aki' || (runtime === 'pi' && !provider) ? CpuIcon : undefined);
  return <span className="composer-picker-mark" data-runtime={runtime} data-provider={provider}>
    {drawn ? React.createElement(drawn, { size: 16 }) : <span className="composer-picker-initial" aria-hidden="true">{[...label!][0].toUpperCase()}</span>}
  </span>;
}

/** A model's name, its region or context size after it in quiet text. */
function ModelName({ info }: { info: Pick<AgentModelInfo, 'id' | 'label'> }) {
  const { name, note } = splitModelLabel(info.label || info.id);
  return <>{name}{note && <span className="composer-picker-note">{note}</span>}</>;
}

/** Shows a row's whole name when the list cuts it off. */
function CutNameTip({ name, children }: { name: string; children: React.ReactElement<React.HTMLAttributes<HTMLElement>> }) {
  const [cut, setCut] = useState(false);
  return <HoverTip label={name} disabled={!cut}>{React.cloneElement(children, { onPointerEnter: (event: React.PointerEvent<HTMLElement>) => {
    const text = event.currentTarget.querySelector('.composer-picker-model-name');
    // Before the mouse event that follows, which starts the tip.
    flushSync(() => setCut(!!text && text.scrollWidth > text.clientWidth));
  } })}</HoverTip>;
}

/** The rail's own tab beside the group ids. */
const FAVORITES = 'favorites';
/** The tab of the model in use, until another is opened. */
const CURRENT = 'current';
const PICKER_HEIGHT = 404;
/** Rows drawn at first and added near the end of the list: a provider can have hundreds. */
const ROWS_STEP = 60;

/** Each owner's preferences as last read, so the picker reopens on its favorites without waiting for the read. */
const lastPreferences = new Map<string, ModelPickerPreferences>();
/** @testonly */
export function resetPickerMemoryForTests() { lastPreferences.clear(); }
/** Opens on the favorites when the model in use is one of them. */
const openingTab = (preferences: ModelPickerPreferences, inUse: ModelPickerIdentity) =>
  [...preferences.pins, ...preferences.slots].some(m => m && modelPickerKey(m) === modelPickerKey(inUse)) ? FAVORITES : CURRENT;

/** The favorites before the catalogs and usage are here to settle them: the pins, then the slots as last stored. */
function openingSlots(preferences?: ModelPickerPreferences): Array<ModelPickerIdentity | null> {
  if (!preferences) return [];
  const known = [...preferences.pins, ...preferences.slots].filter((m): m is ModelPickerIdentity => !!m);
  return favoriteSlots(preferences.pins, known, preferences.slots, new Set(known.map(modelPickerKey)));
}

/** A phone keeps the picker of before 2026-12-21 (owner, 2026-12-22); the desktop has the rail. */
export function ComposerModelPicker(props: ComposerModelPickerProps) {
  return usePhoneLayout() ? <PhoneModelPicker {...props} /> : <RailModelPicker {...props} />;
}

function RailModelPicker(props: ComposerModelPickerProps) {
  const { anchor, resolvedBinding, agentStatus } = props;
  const { groups, scope, ownerScope } = useModelPickerCatalogs(props);
  const activeOwnerScope = useRef(ownerScope);
  activeOwnerScope.current = ownerScope;
  const listId = useId();
  const rowId = (m: ModelPickerIdentity) => `${listId}-${encodeURIComponent(modelPickerKey(m)).replace(/[^A-Za-z0-9_-]/g, (c) => `_${c.charCodeAt(0).toString(16)}`)}`;
  const present = useIsPresent();
  const surfaceRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const propsRef = useRef(props);
  const mounted = useRef(true);
  const queue = useRef(Promise.resolve());
  const isLive = () => mounted.current && activeOwnerScope.current === ownerScope;
  const savingCount = useRef(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [railEdges, setRailEdges] = useState({ top: false, bottom: false });
  const [drawn, setDrawn] = useState({ list: '', count: ROWS_STEP });
  const [effortChanged, setEffortChanged] = useState(false);
  const [previewEffort, setPreviewEffort] = useState<AgentReasoning>();
  const [preferences, setPreferences] = useState<ModelPickerPreferences>(() => lastPreferences.get(ownerScope) ?? emptyModelPickerPreferences());
  const prefRef = useRef(preferences);
  const [favoritesReady, setFavoritesReady] = useState(false);
  const [favoritesError, setFavoritesError] = useState(false);
  const frozenSlots = useRef<Array<ModelPickerIdentity | null> | null>(null);
  const [slots, setSlots] = useState(() => openingSlots(lastPreferences.get(ownerScope)));
  const [usage, setUsage] = useState<ModelPickerIdentity[]>([]);
  const [preferenceRevision, setPreferenceRevision] = useState(0);
  const [ultracodePending, setUltracodePending] = useState<boolean | null>(null);
  const [position, setPosition] = useState({ left: anchor.x, top: anchor.y, maxHeight: PICKER_HEIGHT });
  const bindingHasProvider = props.catalogCapabilities?.providerModels
    ?? (resolvedBinding.runtime === agentStatus?.runtime ? agentStatus.capabilities.providerModels : resolvedBinding.runtime === 'pi');
  const selectedInitial = { runtime: resolvedBinding.runtime, provider: bindingHasProvider ? resolvedBinding.provider : undefined,
    model: resolvedBinding.model ?? resolveComposerModel(resolvedBinding, agentStatus, props.providerModels, props.providers)?.id ?? '' };
  const selected = useRef<ModelPickerIdentity>(selectedInitial);
  // Unset, it shows the runtime in use until the first read of the favorites; aiming at a row settles it there.
  const [tab, setTab] = useState(() => { const known = lastPreferences.get(ownerScope); return known && openingTab(known, selectedInitial); });
  const [selectedKey, setSelectedKey] = useState(modelPickerKey(selectedInitial));
  const [highlight, setHighlight] = useState(modelPickerKey(selectedInitial));
  const aimTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  /** The keyboard was used last: rows that move under a resting pointer do not take the highlight. */
  const keyboardLast = useRef(false);
  const clearAim = useCallback(() => { if (aimTimer.current) clearTimeout(aimTimer.current); aimTimer.current = null; }, []);
  useLayoutEffect(() => { propsRef.current = props; prefRef.current = preferences; });
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; clearAim(); }; }, [clearAim]);
  useEffect(() => {
    if (!savingCount.current) {
      const before = modelPickerKey(selected.current), now = modelPickerKey(selectedInitial);
      selected.current = selectedInitial;
      setSelectedKey(now);
      // Not aimed at another model: the effort column follows the one in use.
      setHighlight(shown => shown === before ? now : shown);
    }
  }, [selectedInitial.runtime, selectedInitial.provider, selectedInitial.model]); // selection is acknowledged by the parent

  const keepPreferences = (next: ModelPickerPreferences) => {
    prefRef.current = next; setPreferences(next); lastPreferences.set(ownerScope, next);
  };
  useEffect(() => {
    let alive = true;
    frozenSlots.current = null;
    setSlots(openingSlots(lastPreferences.get(ownerScope)));
    setPreferences(lastPreferences.get(ownerScope) ?? emptyModelPickerPreferences());
    setFavoritesReady(false);
    setFavoritesError(false);
    void fetchModelPickerData(scope.base).then(data => {
      if (!alive) return;
      keepPreferences(data.preferences);
      setSlots(openingSlots(data.preferences));
      setUsage(data.usage);
      setFavoritesReady(true);
      setTab(open => open ?? openingTab(data.preferences, selected.current));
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
      void saveModelPickerPreferences(scope.base, { slots: next }).then(stored => lastPreferences.set(ownerScope, stored), () => { if (mounted.current) setError('Couldn’t save favorite shortcuts'); });
    }
  }, [favoritesReady, anyLoading, catalogSignature, usage, scope.base]);
  const byKey = new Map(allModels.map(m => [modelPickerKey(m), m]));
  const needle = query.trim().toLowerCase();
  const searching = needle !== '';
  const matches = (m: PickerModel) => `${m.info.label ?? ''} ${m.model} ${m.info.description ?? ''} ${m.group.label}`.toLowerCase().includes(needle);
  const favorites = slots.flatMap(m => m && byKey.get(modelPickerKey(m)) ? [byKey.get(modelPickerKey(m))!] : []);
  const activeTab = tab !== FAVORITES && groups.some(g => g.id === tab) ? tab! : tab === FAVORITES || !currentGroup ? FAVORITES : currentGroup.id;
  const activeGroup = groups.find(g => g.id === activeTab);
  const rowsOf = (id: string) => id === FAVORITES ? favorites : allModels.filter(m => m.group.id === id);
  const rows = needle ? allModels.filter(matches) : rowsOf(activeTab);
  const usable = (list: PickerModel[]) => list.filter(m => m.group.providerInfo?.hasKey !== false);
  const navigable = usable(rows);
  const highlighted = navigable.find(m => modelPickerKey(m) === highlight) ?? navigable[0];
  const listKey = needle ? `search:${needle}` : activeTab;
  const reach = (key: string) => rows.findIndex(m => modelPickerKey(m) === key) + 10;
  const drawnCount = Math.max(drawn.list === listKey ? drawn.count : ROWS_STEP, reach(selectedKey), highlighted ? reach(modelPickerKey(highlighted)) : 0);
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
    const target = anchor.trigger?.closest('.terminal-composer')?.querySelector<HTMLElement>('textarea, [contenteditable="true"]') ?? anchor.trigger;
    target?.focus({ preventScroll: true });
    propsRef.current.onClose();
  }, [anchor.trigger, clearAim]);
  useBackLayer(present, { back: dismiss });
  useLayoutEffect(() => {
    searchRef.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!present) return;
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
  }, [present, anchor.trigger, dismiss]);
  useAnchoredPosition({ anchor: anchor.trigger ?? null, surfaceRef,
    dependencies: [anchor, !!error], measure: () => {
      if (!surfaceRef.current) return;
      const rect = measureSurface(surfaceRef.current);
      const trigger = anchor.trigger?.getBoundingClientRect();
      const vp = window.visualViewport;
      const topEdge = vp?.offsetTop ?? 0, leftEdge = vp?.offsetLeft ?? 0;
      const height = vp ? visibleHeightOf(vp) : window.innerHeight, width = vp?.width ?? window.innerWidth;
      const above = (trigger?.top ?? anchor.anchorBottom ?? anchor.y) - 6;
      const below = anchor.trigger ? composerMenuBelowEdge(anchor.trigger) : anchor.y;
      const side = pickMenuSide({ aboveSpace: above - topEdge - 8, belowSpace: topEdge + height - below - 8, wanted: PICKER_HEIGHT, preferBelow: anchor.preferBelow });
      const maxHeight = Math.max(80, Math.min(PICKER_HEIGHT, side === 'above' ? above - topEdge - 8 : topEdge + height - below - 8));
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
    // The row the binding's default resolves to saves its name when picked: until then the default may change under it.
    const namesDefault = !chosenEffort && !propsRef.current.resolvedBinding.model;
    if (m.model && (namesDefault || modelPickerKey(m) !== modelPickerKey(previous))) await call(() => propsRef.current.onSaveModel(m.model));
    selected.current = identity(m);
    if (isLive()) setSelectedKey(modelPickerKey(m));
    const nextEffort = chosenEffort ?? remembered(m);
    // Back on the chat's own model, the model pick alone drops the queued change and its effort.
    const restoresSaved = !chosenEffort && nextEffort !== undefined && nextEffort === savedEffort(m);
    if (nextEffort && !restoresSaved && (chosenEffort || modelPickerKey(m) !== modelPickerKey(previous))) await call(() => propsRef.current.onSaveReasoning(nextEffort));
    if (nextEffort) {
      const next = await saveModelPickerPreferences(scope.base, { effort: { model: identity(m), level: nextEffort } });
      if (isLive()) keepPreferences(next);
    }
  };
  const selectModel = (m: PickerModel, chosenEffort?: AgentReasoning, close = false) => {
    clearAim(); setHighlight(modelPickerKey(m));
    setEffortChanged(false); setPreviewEffort(undefined);
    void save(() => applyModel(m, chosenEffort), close);
  };
  const focusModel = (m: PickerModel) => { clearAim(); setTab(open => open ?? CURRENT); setHighlight(modelPickerKey(m)); setEffortChanged(false); setPreviewEffort(undefined); };
  const keyboard = (event: React.KeyboardEvent) => {
    event.stopPropagation();
    keyboardLast.current = true;
    if (isImeComposing(event)) return;
    if ((event.metaKey || event.ctrlKey) && /^[1-5]$/.test(event.key)) {
      const m = slots[Number(event.key) - 1]; const found = m && byKey.get(modelPickerKey(m));
      if (found && found.group.providerInfo?.hasKey !== false) { event.preventDefault(); selectModel(found, undefined, true); } return;
    }
    if (event.key === 'Tab') { dismiss(); return; }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const at = highlighted ? navigable.indexOf(highlighted) : -1;
      let next = navigable[at + step] as PickerModel | undefined;
      if (!next && needle) next = navigable.at(step > 0 ? 0 : -1);
      if (!next) {
        // Past an end the list runs on into the next tab that has models, so the arrows alone reach every one.
        const tabs = [FAVORITES, ...groups.map(g => g.id)];
        for (let i = 1; i <= tabs.length && !next; i++) {
          const id = tabs[(tabs.indexOf(activeTab) + step * i + tabs.length * 2) % tabs.length];
          next = usable(rowsOf(id)).at(step > 0 ? 0 : -1);
          if (next) flushSync(() => setTab(id));
        }
      }
      if (!next) return;
      event.preventDefault();
      const target = next;
      flushSync(() => focusModel(target));
      const row = document.getElementById(rowId(target));
      if (event.target !== searchRef.current) row?.focus({ preventScroll: true });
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
    const rail = railRef.current;
    if (!rail) return;
    const measure = () => setRailEdges(prev => {
      const next = { top: rail.scrollTop > 1, bottom: rail.scrollTop + rail.clientHeight < rail.scrollHeight - 1 };
      return prev.top === next.top && prev.bottom === next.bottom ? prev : next;
    });
    measure();
    rail.addEventListener('scroll', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(rail);
    return () => { rail.removeEventListener('scroll', measure); observer?.disconnect(); };
  }, [groups.length]);
  // A tab opens on the model in use, also when it is far down a long list.
  useLayoutEffect(() => {
    const list = listRef.current;
    const picked = list?.querySelector<HTMLElement>('[aria-checked="true"]')?.parentElement;
    if (list && picked && picked.offsetTop + picked.offsetHeight > list.clientHeight) list.scrollTop = picked.offsetTop - list.clientHeight / 2;
  }, [activeTab, searching]);

  const pinned = new Set(preferences.pins.map(modelPickerKey));
  const inFavorites = activeTab === FAVORITES && !needle;
  // Rows of several runtimes carry their icons; one runtime's own tab does not repeat it.
  const mixed = inFavorites || !!needle;
  const row = (m: PickerModel) => {
    const key = modelPickerKey(m), name = m.info.label || m.model;
    const slot = inFavorites ? slots.findIndex(s => s && modelPickerKey(s) === key) : -1;
    const hints = [mixed && m.group.label, m.info.imageInput === false && 'No images'].filter(Boolean).join(', ');
    const unavailable = m.group.providerInfo?.hasKey === false;
    return <div className="composer-picker-model" data-highlighted={highlighted && modelPickerKey(highlighted) === key || undefined} key={key}
      onPointerEnter={e => {
        if (e.pointerType === 'touch') return;
        if (unavailable || (keyboardLast.current && e.clientX === pointer.current.x && e.clientY === pointer.current.y)) return;
        clearAim();
        if (e.clientX > pointer.current.x + 2) aimTimer.current = setTimeout(() => focusModel(m), 200);
        else focusModel(m);
      }}>
      <CutNameTip name={name}><button type="button" role="menuitemradio" aria-checked={selectedKey === key} aria-label={name} aria-description={hints || undefined} disabled={unavailable}
        id={rowId(m)} data-model-key={key} className="composer-picker-model-select" onFocus={() => focusModel(m)} onClick={() => selectModel(m)}>
        {mixed && <ModelIcon runtime={m.runtime} provider={m.provider} label={m.group.label} />}
        <span className="composer-picker-model-name"><ModelName info={m.info} /></span>
        {m.info.imageInput === false && <span className="composer-picker-no-images" title="No images" aria-label="No images"><ImageOffIcon size={13} /></span>}
        {props.runningModel && modelPickerKey(props.runningModel) === key && <span role="status" aria-label="Replying with this model" className="composer-picker-running" />}
      </button></CutNameTip>
      <HoverTip label={pinned.has(key) ? `Unpin ${name}` : `Pin ${name}`}>
        <button type="button" className="composer-picker-pin" aria-label={`${pinned.has(key) ? 'Unpin' : 'Pin'} ${name}`}
          aria-pressed={pinned.has(key)} disabled={!m.model || !favoritesReady || favoritesError} onClick={() => void save(async () => {
            const current = prefRef.current.pins;
            const pins = current.some(p => modelPickerKey(p) === key) ? current.filter(p => modelPickerKey(p) !== key) : [...current, identity(m)];
            const next = await saveModelPickerPreferences(scope.base, { pins });
            if (isLive()) keepPreferences(next);
          })}>
          <StarIcon size={14} fill={pinned.has(key) ? 'currentColor' : 'none'} />
        </button>
      </HoverTip>
      <span className="composer-picker-check michi-menu-glyph" aria-hidden="true">{selectedKey === key ? <CheckIcon size={14} />
        : slot >= 0 && <span className="composer-picker-shortcut">⌘{slot + 1}</span>}</span>
    </div>;
  };
  const tiers = props.serviceTier !== undefined && props.onSaveServiceTier ? highlighted?.info.serviceTiers ?? [] : [];
  const showUltracode = !!(highlighted?.group.capabilities?.ultracode && props.ultracode && props.onSaveUltracode);
  // The column's model may not be the one in use yet: its switch picks it first.
  const pickShown = async () => { if (highlighted && modelPickerKey(highlighted) !== modelPickerKey(selected.current)) await applyModel(highlighted); };
  const extras = (showUltracode || tiers.length > 0) && <div className="composer-picker-extras">
    {showUltracode && <HoverTip label={ultracodeNote(props.ultracode!)}><span className="composer-picker-switch-wrap">
      <PickerSwitchRow name="Ultracode" checked={ultracodePending ?? props.ultracode!.enabled} disabled={false}
        unavailable={props.ultracode!.available === false} onClick={() => {
          const next = !(ultracodePending ?? props.ultracode!.enabled); setUltracodePending(next);
          void save(async () => { await pickShown(); await propsRef.current.onSaveUltracode?.(next); }).then(ok => { if (!ok) setUltracodePending(null); });
        }} />
    </span></HoverTip>}
    {tiers.map(tier => <ServiceTierSwitch key={tier.id} tier={tier} on={props.serviceTier === tier.id} disabled={false}
      onToggle={next => save(async () => { await pickShown(); await propsRef.current.onSaveServiceTier?.(next ? tier.id : null); })} />)}
  </div>;
  const effortColumn = <aside className="composer-picker-effort" aria-label="Thinking effort" onPointerEnter={clearAim}>
    <header className="composer-picker-title">
      <span className="composer-picker-title-name composer-picker-effort-model">{highlighted && <ModelName info={highlighted.info} />}</span>
    </header>
    <div role="menu" aria-label="Effort levels">
      {levels.map(level => <button type="button" role="menuitemradio" key={level} aria-checked={effort === level}
        className="composer-picker-effort-level" disabled={highlighted?.group.providerInfo?.hasKey === false} onClick={() => highlighted && selectModel(highlighted, level, true)}>
        <span>{REASONING_LABELS[level]}</span>
        <span className="composer-picker-check">{effort === level && <CheckIcon size={14} />}</span>
      </button>)}
    </div>
    {extras}
  </aside>;
  const openTab = (id: string) => {
    clearAim(); setTab(id); setQuery('');
    setHighlight(selectedKey); setEffortChanged(false); setPreviewEffort(undefined);
  };
  const railButton = (id: string, label: string, icon: React.ReactNode) => <HoverTip key={id} label={label} side="right">
    <button type="button" aria-label={label} aria-pressed={!needle && activeTab === id} className="composer-picker-rail-button"
      onMouseDown={e => e.preventDefault()} onClick={() => openTab(id)}>{icon}</button>
  </HoverTip>;
  const groupButton = (g: PickerGroup) => railButton(g.id, g.label, <ModelIcon runtime={g.runtime} provider={g.provider} label={g.label} />);
  const piGroups = groups.filter(g => g.runtime === 'pi');
  const skeletons = (label: string, count: number) => <div className="composer-picker-skeletons" aria-label={label}>{Array.from({ length: count }, (_, i) => <span key={i} />)}</div>;
  const groupStatus = (group: PickerGroup) => <>
    {group.loading && <span role="status">{group.waiting ? 'Still loading' : 'Loading'}</span>}
    {group.error && <span className="composer-picker-group-error">Couldn't load models</span>}
    {group.error && <HoverTip label={group.error}><button type="button" className="composer-picker-icon" aria-label={`Retry ${group.label}`} onClick={group.retry}><RetryIcon size={14} /></button></HoverTip>}
  </>;
  // A stored favorite whose catalog is still on its way holds its place.
  const favoritesKnown = favoritesReady || lastPreferences.has(ownerScope);
  const favoriteRows = favoritesKnown ? slots.flatMap(m => {
    if (!m) return [];
    const found = byKey.get(modelPickerKey(m));
    if (found) return [row(found)];
    return groups.some(g => g.runtime === m.runtime && g.loading) ? [<div className="composer-picker-model" key={modelPickerKey(m)}>{skeletons('Loading model', 1)}</div>] : [];
  }) : [];
  const title = needle ? 'Results' : activeGroup?.label ?? 'Favorites';
  const content = <div className="composer-picker-body" aria-busy={saving} onKeyDown={keyboard}
    onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}
    onWheel={() => { keyboardLast.current = false; }}
    onPointerMove={e => {
      if (e.clientX !== pointer.current.x || e.clientY !== pointer.current.y) keyboardLast.current = false;
      pointer.current = { x: e.clientX, y: e.clientY };
    }}
    onPointerLeave={e => {
      // Nothing is aimed at any more: the column goes back to the model in use.
      clearAim();
      const picked = !needle && rows.find(m => modelPickerKey(m) === selectedKey);
      if (e.pointerType === 'mouse' && picked && highlight !== selectedKey) focusModel(picked);
    }}>
    <div className="composer-picker-frame">
      <div ref={railRef} className="composer-picker-rail" role="group" aria-label="Model groups" data-fade-top={railEdges.top || undefined} data-fade-bottom={railEdges.bottom || undefined}>
        {railButton(FAVORITES, 'Favorites', <StarIcon size={16} />)}
        <span className="composer-picker-rail-gap" />
        {groups.filter(g => g.runtime !== 'pi').map(groupButton)}
        {/* Pi's providers sit below one line, so they read as one runtime. */}
        {piGroups.length > 0 && <span className="composer-picker-rail-line" />}
        {piGroups.map(groupButton)}
      </div>
      <div className="composer-picker-panel">
        <div className="michi-menu-search"><SearchIcon size={14} aria-hidden="true" className="composer-picker-search-icon" /><input ref={searchRef} type="search" aria-label="Search models" aria-controls={listId} aria-activedescendant={highlighted ? rowId(highlighted) : undefined} placeholder="Search all models" value={query}
          onChange={e => { setQuery(e.target.value); setHighlight(e.target.value.trim() ? '' : selectedKey); setEffortChanged(false); }} /></div>
        <div className="composer-picker-columns">
          <div className="composer-picker-main">
            <header className="composer-picker-title"><span className="composer-picker-title-name">{title}</span>
              {needle ? anyLoading && <span role="status">Loading</span> : activeGroup ? groupStatus(activeGroup)
                : favoritesError && <button type="button" className="composer-picker-icon" aria-label="Retry favorites" onClick={() => setPreferenceRevision(v => v + 1)}><RetryIcon size={14} /></button>}
            </header>
            <div ref={listRef} key={needle ? 'results' : activeTab} id={listId} role="menu" aria-label="Models" className="composer-picker-content"
              onScroll={e => { const list = e.currentTarget; if (drawnCount < rows.length && list.scrollTop + 2 * list.clientHeight > list.scrollHeight) setDrawn({ list: listKey, count: drawnCount + ROWS_STEP }); }}>
              <section role="group" aria-label={title} data-group={needle ? undefined : activeTab}>
                {!needle && activeGroup?.providerInfo?.hasKey === false && <p className="composer-picker-status">No API key</p>}
                {inFavorites ? favoriteRows : rows.slice(0, drawnCount).map(row)}
                {inFavorites && !favoritesKnown && skeletons('Loading favorites', 3)}
                {inFavorites && favoritesKnown && !favoriteRows.length && <p className="composer-picker-status">{favoritesError ? 'Couldn’t load favorites' : 'Pin models to keep them here'}</p>}
                {!needle && activeGroup?.loading && skeletons(`Loading ${activeGroup.label}`, 2)}
                {!needle && activeGroup && !rows.length && !activeGroup.loading && <p className="composer-picker-status">{activeGroup.error || 'No models available'}</p>}
                {needle && !navigable.length && <p role="status" className="composer-picker-status">No matching models</p>}
              </section>
              {needle && groups.filter(g => g.error && !g.models.length).map(g => <div className="composer-picker-title" key={g.id}><span className="composer-picker-title-name">{g.label}</span>{groupStatus(g)}</div>)}
            </div>
          </div>
          {effortColumn}
        </div>
      </div>
    </div>
    {error && <div role="alert" className="composer-picker-status composer-picker-error">{error}</div>}
  </div>;
  return <PopoverSurface ref={surfaceRef} menuKind="composer" zIndex={props.zIndex} left={position.left} top={position.top} width={456} maxWidth="calc(100vw - 16px)" maxHeight={position.maxHeight}
    role="dialog" aria-label="Model settings" escapeLayer="over" className="composer-picker" style={{ height: position.maxHeight, overflow: 'hidden' }}>{content}</PopoverSurface>;
}
