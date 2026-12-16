import { installabilityFor, planHost, type InstallPlan } from './installability';
import type { AcpAgentReceipt } from './receipts';
import type { RegistryIndex, RegistryPlatform } from './schema';

/** At most one automatic update check a day (owner 2026-12-10). */
export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60_000;

/** Why an install or update must be confirmed again. */
export type ConfirmationReason = 'first_install' | 'host_changed' | 'kind_changed';

/**
 * A first install is always confirmed: the third-party agent sends the
 * user's code to its own model provider. An update is confirmed again only
 * when it downloads from another host or as another distribution kind.
 */
export function confirmationReason(receipt: AcpAgentReceipt | null, plan: InstallPlan): ConfirmationReason | null {
    if (!receipt) return 'first_install';
    if (plan.kind !== receipt.confirmedKind) return 'kind_changed';
    if (planHost(plan) !== receipt.confirmedHost) return 'host_changed';
    return null;
}

export interface UpdateState {
    readonly updateAvailable: boolean;
    /** The registry's version, when the agent is still listed. */
    readonly latestVersion?: string;
    /** Set when the update would need a new confirmation. */
    readonly reconfirm?: ConfirmationReason;
}

/**
 * Each receipt against the index: an update is available when the registry
 * lists another version that installs here. Only a flag: nothing installs.
 */
export function checkForUpdates(
    receipts: readonly AcpAgentReceipt[],
    index: RegistryIndex,
    platform: RegistryPlatform | null,
): Map<string, UpdateState> {
    const byId = new Map(index.agents.map((agent) => [agent.id, agent]));
    const states = new Map<string, UpdateState>();
    for (const receipt of receipts) {
        const agent = byId.get(receipt.id);
        if (!agent) {
            states.set(receipt.id, { updateAvailable: false });
            continue;
        }
        const installability = installabilityFor(agent, platform);
        const updateAvailable = agent.version !== receipt.version && installability.installable;
        const reconfirm = updateAvailable && installability.installable ? confirmationReason(receipt, installability.plan) : null;
        states.set(receipt.id, { updateAvailable, latestVersion: agent.version, ...(reconfirm ? { reconfirm } : {}) });
    }
    return states;
}

/** Whether an automatic check is due: none yet, or the last one is a day old. */
export function updateCheckDue(lastCheckedAt: number | null, now: number): boolean {
    return lastCheckedAt === null || now - lastCheckedAt >= UPDATE_CHECK_INTERVAL_MS;
}
