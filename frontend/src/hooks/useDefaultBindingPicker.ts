import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { saveAgentOptions, type AgentModelInfo, type AgentReasoning, type AgentStatus } from '../services/api';
import { filterAvailableRuntimes } from '../lib/runtimeVisibility';
import { resolveNodeBinding, type PendingNodeBindingOverride } from '../state/nodeBindingResolution';
import { useRuntimeCatalog, useWarmRuntimeCatalogs } from './useRuntimeCatalog';

/** The status runtime's catalog, as its caller loads it. */
interface StatusCatalog {
  models: readonly AgentModelInfo[];
  loading: boolean;
  error: string | null;
  retry: () => void;
}

/**
 * The model picker over the global defaults new chats start from: Home's
 * composer and Settings › Runtime & model show it and save the same options.
 *
 * A runtime pick shows at once and saves behind it. Until agent status
 * reports that runtime, and its catalog has something to show, only the
 * picker and its trigger show the pick, from its own catalog read (warmed
 * while the menu was open); the caller's other logic keeps the status and
 * catalog it has.
 */
export function useDefaultBindingPicker({ agentStatus, refreshAgentStatus, connectionId, menuOpen, catalog }: {
  agentStatus: AgentStatus | null;
  refreshAgentStatus: () => void;
  connectionId: string | undefined;
  menuOpen: boolean;
  catalog: StatusCatalog;
}) {
  const [picked, setPicked] = useState<{
    pick: number;
    override: PendingNodeBindingOverride & { runtime: string };
    /** The status shown when the save landed: the next one is the saved state, whichever runtime it names. */
    savedWith?: AgentStatus | null;
  } | null>(null);
  const runtimePicks = useRef(0);
  // The newest pick's save: true once it is saved.
  const runtimeSaves = useRef<Promise<boolean>>(Promise.resolve(true));
  const statusRef = useRef(agentStatus);
  statusRef.current = agentStatus;
  const statusCatalogEmpty = catalog.loading && catalog.models.length === 0;
  // Dropped when status goes (another backend), or reports another runtime after the save.
  const holdsPick = !!picked && !!agentStatus && (picked.override.runtime === agentStatus.runtime
    ? statusCatalogEmpty : picked.savedWith === undefined || picked.savedWith === agentStatus);
  const switching = holdsPick ? picked.override : null;
  useEffect(() => {
    if (picked && !holdsPick) setPicked(null);
  }, [picked, holdsPick]);
  // What status reports for a runtime once it is the default (backend
  // resolveProvider, resolveModel, resolveReasoning), so neither the
  // catalog read nor the chip changes when status lands. An older backend
  // names only the provider memory, and Pi with none remembered picks one by
  // its keys, whose catalog then loads.
  const defaultsAfterSwitch = (runtime: string): PendingNodeBindingOverride & { runtime: string } => {
    const option = agentStatus?.availableRuntimes.find(({ id }) => id === runtime);
    return {
      runtime,
      provider: option?.defaultProvider ?? agentStatus?.providerByRuntime?.[runtime] ?? agentStatus?.provider,
      ...(option?.defaultModel !== undefined && { model: option.defaultModel }),
      ...(option?.defaultReasoning !== undefined && { reasoning: option.defaultReasoning }),
    };
  };
  const switchingCatalog = useRuntimeCatalog({
    enabled: !!switching,
    pickerOpen: false,
    connectionId,
    runtime: switching?.runtime,
    provider: switching?.provider,
  });
  const picker = switching ? {
    binding: resolveNodeBinding(null, agentStatus, switching,
      switchingCatalog.providers.length > 0 ? switchingCatalog.providers : undefined),
    capabilities: switchingCatalog.capabilities,
    models: switchingCatalog.models,
    providers: switchingCatalog.providers,
    loading: switchingCatalog.loading,
    error: switchingCatalog.error,
    retry: switchingCatalog.retry,
  } : {
    // No node exists yet: resolveNodeBinding(null, agentStatus) is the global default.
    binding: resolveNodeBinding(null, agentStatus), capabilities: null, models: catalog.models, providers: agentStatus?.providers,
    loading: catalog.loading, error: catalog.error,
    // An empty catalog here may mean the status never arrived (the catalog read
    // waits on its capabilities), so reload the status then, not the catalog.
    retry: agentStatus ? catalog.retry : refreshAgentStatus,
  };
  useWarmRuntimeCatalogs({
    enabled: menuOpen,
    connectionId,
    targets: menuOpen ? filterAvailableRuntimes(agentStatus?.availableRuntimes ?? [])
      .filter(({ id }) => id !== picker.binding.runtime)
      .map(({ id }) => ({ runtime: id, provider: defaultsAfterSwitch(id).provider })) : [],
  });
  const switchRuntime = (runtimeId: string) => {
    const pick = ++runtimePicks.current;
    setPicked({ pick, override: defaultsAfterSwitch(runtimeId) });
    // In order, so the backend ends on the newest pick; only that one reloads
    // status, or takes the pick back and says why.
    const saved = runtimeSaves.current
      .then(() => saveAgentOptions({ runtime: runtimeId }))
      .then((result) => { if (!result.ok) throw new Error(result.error); });
    runtimeSaves.current = saved.then(() => true, () => false);
    void saved.then(
      () => {
        if (pick !== runtimePicks.current) return;
        setPicked((current) => current?.pick === pick ? { ...current, savedWith: statusRef.current } : current);
        refreshAgentStatus();
      },
      (error: unknown) => {
        if (pick !== runtimePicks.current) return;
        setPicked((current) => current?.pick === pick ? null : current);
        refreshAgentStatus();
        toast.error('Couldn’t switch runtime', { description: (error as Error).message });
      });
  };
  // Provider, model and effort picks are the global defaults of the runtime
  // this picker shows. The backend refuses them if its active runtime has
  // changed since; reload status either way so the picker shows what is saved.
  // A runtime pick still saving lands first.
  const saveDefault = async (patch: { provider?: string; model?: string; reasoning?: AgentReasoning }) => {
    await runtimeSaves.current;
    const result = await saveAgentOptions({ ...patch, expectedRuntime: switching?.runtime ?? agentStatus?.runtime });
    refreshAgentStatus();
    if (!result.ok) throw new Error(result.error);
  };
  return {
    picker,
    /** The runtime pick that shows ahead of status, if any. */
    switching,
    switchRuntime,
    saveDefault,
    /** Resolves with whether the newest runtime pick saved. */
    runtimeSaved: () => runtimeSaves.current,
  };
}
