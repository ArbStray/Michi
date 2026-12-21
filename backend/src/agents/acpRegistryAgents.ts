import path from 'node:path';
import type {
  AcpRegistryAgentStatus, AcpRegistryAgentView, AcpRegistryConfirmationReason, AcpRegistryErrorCode, AcpRegistryJob,
  AcpRegistryListResponse,
} from 'michi-shared';
import { RUNTIME_NOT_INSTALLED_CODE } from 'michi-shared';
import {
  ACP_REGISTRY_ALLOW_TOKEN, InstallError, UPDATE_CHECK_INTERVAL_MS, acpAgentsRoot, checkForUpdates, confirmationFor,
  confirmationReason, createRegistryClient, currentRegistryPlatform, installAgent, listReceipts, planHost, readReceipt,
  registryIdOfRuntime, registryListings, registryRuntimeId, removeAgent, sweepAgentsRoot,
  type AcpAgentReceipt, type FetchLike, type InstallPlan, type RegistryAgent, type RegistryClient, type RegistryListing,
  type RegistryPlatform, type RegistrySnapshot,
} from 'michi-runtime/internal/adapters/acpRegistry/index';
import type { AgentRuntime } from './types';
import { getRuntime, registerRuntime, unregisterRuntime } from './registry';
import { dropSession, listLiveSessions, peekLiveSession } from './sessionRegistry';
import { stopRuntime } from './runtimeSwitches';
import { log } from '../services/logger';

/**
 * ACP Registry agents as Michi runtimes (owner 2026-12-10): the registry's
 * listing, installs and updates in the background on the user's request
 * only, removal, and the runtimes `acp-<id>` registered from the receipts at
 * start and on install, update or remove without a restart. Installs land on
 * this Backend's machine, which is the remote one for a remote workspace.
 */

export class AcpRegistryError extends Error {
  constructor(
    readonly code: AcpRegistryErrorCode,
    readonly status: number,
    message: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/**
 * Whether this Backend allows registry agents: not in cloud mode, and when
 * MICHI_ENABLED_RUNTIMES is set (a deployment that picked its runtimes), only
 * if it lists `acp-registry`. Unset, as on a desktop, allows them.
 */
export function registryAgentsAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.MICHI_CLOUD === '1') return false;
  const list = env.MICHI_ENABLED_RUNTIMES?.trim();
  if (!list) return true;
  return list.split(',').map((id) => id.trim()).includes(ACP_REGISTRY_ALLOW_TOKEN);
}

export interface AcpRegistryServiceDeps {
  dataDir: string;
  allowed: boolean;
  /** A runtime for an installed receipt, built with the Backend's runtime deps (server.ts). */
  createRuntime(receipt: AcpAgentReceipt): AgentRuntime;
  /** A chat's turn is running, so its session is not retired yet. */
  isTurnActive(nodeId: string): boolean;
  /** The agent environment npm, bzip2 and the agent start with. */
  spawnEnv: () => NodeJS.ProcessEnv;
  nodeBin: string;
  fetch?: FetchLike;
  npmBin?: string;
  registryUrl?: string;
  platform?: RegistryPlatform | null;
  now?: () => number;
  /** How often a retired instance checks whether its sessions went idle. Default 2 s. */
  retirePollMs?: number;
  probeTimeoutMs?: number;
}

export interface AcpRegistryService {
  readonly allowed: boolean;
  /** At the Backend's start, before any session: sweeps leftovers and registers each installed agent. */
  registerInstalled(): void;
  list(options?: { refresh?: boolean }): Promise<AcpRegistryListResponse>;
  install(id: string, confirm: unknown): AcpRegistryJob;
  update(id: string, confirm: unknown): AcpRegistryJob;
  remove(id: string): Promise<void>;
  status(id: string): AcpRegistryAgentStatus;
  job(id: string): AcpRegistryJob | null;
  /** A chat on a registry agent that is not installed here: why it cannot continue. Null for any other runtime. */
  chatUnavailable(runtimeId: string): { code: typeof RUNTIME_NOT_INSTALLED_CODE; message: string } | null;
  /** Settles once every instance an update replaced has let go of its sessions and shut down (tests). */
  retired(): Promise<void>;
  /** Settles once the agent's current job ended (tests). */
  settled(id: string): Promise<void>;
}

const distributions = (agent: RegistryAgent): AcpRegistryAgentView['distributions'] =>
  (['binary', 'npx', 'uvx'] as const).filter((kind) => agent.distribution[kind] !== undefined);

export function createAcpRegistryService(deps: AcpRegistryServiceDeps): AcpRegistryService {
  const root = acpAgentsRoot(deps.dataDir);
  const now = deps.now ?? Date.now;
  // Read on first use: on Linux the musl check builds a process report, ~20 ms of the server's boot.
  let resolvedPlatform: RegistryPlatform | null | undefined = deps.platform;
  const platform = (): RegistryPlatform | null => {
    if (resolvedPlatform === undefined) resolvedPlatform = currentRegistryPlatform();
    return resolvedPlatform;
  };
  const client: RegistryClient = createRegistryClient({
    cacheFile: path.join(root, 'registry-cache.json'), url: deps.registryUrl, fetch: deps.fetch, now,
  });
  const jobs = new Map<string, AcpRegistryJob>();
  const running = new Map<string, Promise<void>>();
  const retiring = new Set<Promise<void>>();

  const refuseUnlessAllowed = () => {
    if (!deps.allowed) {
      throw new AcpRegistryError('acp_registry_disabled', 404,
        `ACP Registry agents are off on this machine: MICHI_ENABLED_RUNTIMES does not list ${ACP_REGISTRY_ALLOW_TOKEN}, or Michi runs in cloud mode`);
    }
  };

  /**
   * Lets the replaced instance finish what it runs: each of its live
   * sessions is released once its turn ends (the next turn opens on the new
   * instance, so on the new version), then it shuts down.
   */
  const retire = (old: AgentRuntime, runtimeId: string) => {
    const pending = listLiveSessions().filter(({ session }) => session.runtimeId === runtimeId);
    const done = new Promise<void>((resolve) => {
      const step = async () => {
        for (const entry of [...pending]) {
          const { session, owner } = entry;
          if (peekLiveSession(session.id) !== session) {
            pending.splice(pending.indexOf(entry), 1);
          } else if (!deps.isTurnActive(session.id)) {
            pending.splice(pending.indexOf(entry), 1);
            try {
              await old.releaseSession(session.id, owner);
            } catch (error) {
              log.warn('chat', 'registry agent session release failed after an update', { id: runtimeId, nodeId: session.id, error: (error as Error).message });
            }
            if (peekLiveSession(session.id) === session) dropSession(session.id);
          }
        }
        if (pending.length) return;
        clearInterval(timer);
        await old.shutdown().catch((error: unknown) => {
          log.warn('chat', 'replaced registry agent shutdown failed', { id: runtimeId, error: (error as Error).message });
        });
        resolve();
      };
      const timer = setInterval(() => { void step(); }, deps.retirePollMs ?? 2_000);
      timer.unref?.();
      void step();
    });
    retiring.add(done);
    void done.finally(() => retiring.delete(done));
  };

  const register = (receipt: AcpAgentReceipt) => {
    const runtimeId = registryRuntimeId(receipt.id);
    const previous = getRuntime(runtimeId);
    registerRuntime(deps.createRuntime(receipt));
    log.info('boot', 'registry agent registered', { id: runtimeId, version: receipt.version });
    if (previous) retire(previous, runtimeId);
  };

  const snapshot = async (refresh: boolean): Promise<RegistrySnapshot | { error: string }> => {
    try {
      return refresh ? await client.refresh() : await client.load(UPDATE_CHECK_INTERVAL_MS);
    } catch (error) {
      return { error: (error as Error).message };
    }
  };

  const requireConfirmation = (reason: AcpRegistryConfirmationReason, plan: InstallPlan, agent: RegistryAgent) => {
    const host = planHost(plan);
    throw new AcpRegistryError('confirmation_required', 409, reason === 'first_install'
      ? `${agent.name} is a third-party agent: it sends your code and prompts to its own model provider. Confirm to install it from ${host}.`
      : `${agent.name} ${agent.version} downloads ${reason === 'kind_changed' ? `as ${plan.kind}` : `from ${host}`}, not as you confirmed before. Confirm to update.`,
    { reason, downloadHost: host, installKind: plan.kind });
  };

  const start = (agent: RegistryAgent, plan: InstallPlan, action: AcpRegistryJob['action']): AcpRegistryJob => {
    const job: AcpRegistryJob = { agentId: agent.id, action, version: agent.version, phase: 'downloading', startedAt: now() };
    jobs.set(agent.id, job);
    const work = installAgent(agent, plan, confirmationFor(plan), {
      root, spawnEnv: deps.spawnEnv, nodeBin: deps.nodeBin, fetch: deps.fetch, npmBin: deps.npmBin, now, probeTimeoutMs: deps.probeTimeoutMs,
    }, (progress) => {
      job.phase = progress.phase;
      if (progress.receivedBytes !== undefined) job.receivedBytes = progress.receivedBytes;
      if (progress.totalBytes !== undefined) job.totalBytes = progress.totalBytes;
    }).then((receipt) => {
      register(receipt);
      Object.assign(job, { phase: 'installed', endedAt: now() });
      log.info('chat', `registry agent ${action === 'install' ? 'installed' : 'updated'}`, { id: agent.id, version: receipt.version, kind: receipt.kind });
    }, (error: unknown) => {
      const reason = error instanceof InstallError ? error.reason : 'internal';
      Object.assign(job, { phase: 'failed', endedAt: now(), failure: { reason, message: (error as Error).message } });
      log.warn('chat', `registry agent ${action} failed`, { id: agent.id, version: agent.version, reason, error: (error as Error).message });
    }).finally(() => running.delete(agent.id));
    running.set(agent.id, work);
    return job;
  };

  const refuseWhileRunning = (id: string) => {
    if (running.has(id)) throw new AcpRegistryError('job_running', 409, `An install or update of ${id} is already running`);
  };

  const view = (listing: RegistryListing | null, receipt: AcpAgentReceipt | null, updates: ReturnType<typeof checkForUpdates>): AcpRegistryAgentView => {
    const id = listing?.agent.id ?? receipt!.id;
    const agent = listing?.agent;
    const installability = listing?.installability;
    const update = receipt ? updates.get(receipt.id) : undefined;
    const job = jobs.get(id);
    return {
      id, runtimeId: registryRuntimeId(id), name: agent?.name ?? receipt!.name, version: agent?.version ?? receipt!.version,
      ...(agent?.description ? { description: agent.description } : {}),
      ...(agent?.icon ? { icon: agent.icon } : {}),
      authors: agent ? [...agent.authors] : [],
      ...(agent?.license ? { license: agent.license } : {}),
      ...(agent?.licenseUrl ? { licenseUrl: agent.licenseUrl } : {}),
      ...(agent?.repository ? { repository: agent.repository } : {}),
      ...(agent?.website ? { website: agent.website } : {}),
      listed: !!listing,
      distributions: agent ? distributions(agent) : [],
      installable: installability?.installable === true,
      ...(installability && !installability.installable ? { notInstallableReason: installability.reason } : {}),
      ...(installability?.installable ? { installKind: installability.plan.kind, downloadHost: planHost(installability.plan) } : {}),
      ...(receipt ? { installed: {
        version: receipt.version, kind: receipt.kind, installedAt: receipt.installedAt,
        updateAvailable: update?.updateAvailable === true,
        ...(update?.latestVersion ? { latestVersion: update.latestVersion } : {}),
        ...(update?.reconfirm ? { reconfirm: update.reconfirm } : {}),
      } } : {}),
      ...(job ? { job: { ...job } } : {}),
    };
  };

  return {
    allowed: deps.allowed,

    registerInstalled() {
      if (!deps.allowed) return;
      try {
        const removed = sweepAgentsRoot(root);
        if (removed.length) log.info('boot', 'registry agent leftovers removed', { count: removed.length });
      } catch (error) {
        log.warn('boot', 'registry agent sweep failed', { error: (error as Error).message });
      }
      for (const receipt of listReceipts(root)) {
        try {
          register(receipt);
        } catch (error) {
          log.warn('boot', 'registry agent not registered', { id: receipt.id, error: (error as Error).message });
        }
      }
    },

    async list(options = {}) {
      refuseUnlessAllowed();
      const current = await snapshot(options.refresh === true);
      const receipts = listReceipts(root);
      const byId = new Map(receipts.map((receipt) => [receipt.id, receipt]));
      const index = 'error' in current ? null : current.index;
      const listings = index ? registryListings(index, platform()) : [];
      const updates = index ? checkForUpdates(receipts, index, platform()) : new Map();
      const listed = new Set(listings.map((listing) => listing.agent.id));
      return {
        platform: platform(),
        fetchedAt: 'error' in current ? null : current.fetchedAt,
        ...('error' in current ? { fetchError: current.error } : current.fetchError ? { fetchError: current.fetchError } : {}),
        agents: [
          ...listings.map((listing) => view(listing, byId.get(listing.agent.id) ?? null, updates)),
          ...receipts.filter((receipt) => !listed.has(receipt.id)).map((receipt) => view(null, receipt, updates)),
        ],
      };
    },

    install(id, confirm) {
      refuseUnlessAllowed();
      refuseWhileRunning(id);
      if (readReceipt(root, id)) throw new AcpRegistryError('already_installed', 409, `${id} is already installed; update it instead`);
      // The listing comes from the cache the user opened; read synchronously below.
      const cached = client.cached();
      if (!cached) throw new AcpRegistryError('registry_unavailable', 503, 'Open the ACP Registry first: Michi has no index of it yet');
      const listing = registryListings(cached.index, platform()).find((entry) => entry.agent.id === id);
      if (!listing) throw new AcpRegistryError('not_found', 404, `The ACP Registry lists no agent ${id} that Michi can show`);
      if (!listing.installability.installable) {
        throw new AcpRegistryError('not_installable', 409, `${listing.agent.name} cannot be installed here (${listing.installability.reason})`,
          { reason: listing.installability.reason });
      }
      const { plan } = listing.installability;
      if (confirm !== true) requireConfirmation('first_install', plan, listing.agent);
      return start(listing.agent, plan, 'install');
    },

    update(id, confirm) {
      refuseUnlessAllowed();
      refuseWhileRunning(id);
      const receipt = readReceipt(root, id);
      if (!receipt) throw new AcpRegistryError('not_installed', 404, `${id} is not installed`);
      const cached = client.cached();
      if (!cached) throw new AcpRegistryError('registry_unavailable', 503, 'Open the ACP Registry first: Michi has no index of it yet');
      const listing = registryListings(cached.index, platform()).find((entry) => entry.agent.id === id);
      if (!listing) throw new AcpRegistryError('not_found', 404, `The ACP Registry no longer lists ${receipt.name}`);
      if (!listing.installability.installable) {
        throw new AcpRegistryError('not_installable', 409, `${listing.agent.name} ${listing.agent.version} cannot be installed here (${listing.installability.reason})`,
          { reason: listing.installability.reason });
      }
      if (listing.agent.version === receipt.version) throw new AcpRegistryError('up_to_date', 409, `${receipt.name} ${receipt.version} is the registry's version`);
      const { plan } = listing.installability;
      const reason = confirmationReason(receipt, plan);
      if (reason && confirm !== true) requireConfirmation(reason, plan, listing.agent);
      return start(listing.agent, plan, 'update');
    },

    async remove(id) {
      refuseUnlessAllowed();
      refuseWhileRunning(id);
      const runtimeId = registryRuntimeId(id);
      const runtime = getRuntime(runtimeId);
      const receipt = readReceipt(root, id);
      if (!receipt && !runtime) throw new AcpRegistryError('not_installed', 404, `${id} is not installed`);
      if (runtime) {
        unregisterRuntime(runtimeId);
        await stopRuntime(runtime);
      }
      removeAgent(root, id);
      jobs.delete(id);
      log.info('chat', 'registry agent removed', { id: runtimeId });
    },

    status(id) {
      refuseUnlessAllowed();
      const receipt = readReceipt(root, id);
      if (!receipt) throw new AcpRegistryError('not_installed', 404, `${id} is not installed`);
      const runtime = getRuntime(registryRuntimeId(id)) as (AgentRuntime & { authState?: { signedOut: boolean } }) | undefined;
      const availability = runtime?.checkAvailability?.() ?? { available: false, detail: 'Not registered on this Backend' };
      const job = jobs.get(id);
      return {
        id, runtimeId: registryRuntimeId(id), name: receipt.name, version: receipt.version, kind: receipt.kind,
        authMethods: receipt.initialize.authMethods.map((method) => ({ ...method })),
        state: !availability.available ? 'unavailable' : runtime?.authState?.signedOut ? 'needs_sign_in' : 'ready',
        ...(!availability.available && availability.detail ? { detail: availability.detail } : {}),
        ...(job ? { job: { ...job } } : {}),
      };
    },

    job(id) {
      const job = jobs.get(id);
      return job ? { ...job } : null;
    },

    chatUnavailable(runtimeId) {
      const id = registryIdOfRuntime(runtimeId);
      if (!id || getRuntime(runtimeId)) return null;
      const name = client.cached()?.index.agents.find((agent) => agent.id === id)?.name ?? id;
      return {
        code: RUNTIME_NOT_INSTALLED_CODE,
        message: deps.allowed
          ? `${name} is not installed on this machine. Its messages stay readable; install it again from the ACP Registry to continue this chat.`
          : `${name} is an ACP Registry agent, and registry agents are off on this machine (MICHI_ENABLED_RUNTIMES does not list ${ACP_REGISTRY_ALLOW_TOKEN}).`,
      };
    },

    async retired() {
      while (retiring.size) await Promise.all([...retiring]);
    },

    async settled(id) {
      await running.get(id);
    },
  };
}

let configured: AcpRegistryService | null = null;

/** server.ts sets the Backend's service once; routes read it. */
export function configureAcpRegistryService(service: AcpRegistryService | null): void {
  configured = service;
}

export function getAcpRegistryService(): AcpRegistryService | null {
  return configured;
}
