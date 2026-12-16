// The runtime ids of ACP Registry agents: `acp-<registryId>`. This module owns
// the id form; hosts read AgentRuntime properties (fullAccess, userInstalled)
// to tell these runtimes apart, never the prefix.

const PREFIX = 'acp-';

/**
 * The token that allows registry agents in a host's runtime allowlist
 * (Michi: MICHI_ENABLED_RUNTIMES). It is not a runtime id: a registry
 * agent whose id is `registry` would get it, so none is listed
 * (registryListings).
 */
export const ACP_REGISTRY_ALLOW_TOKEN = 'acp-registry';

/** The runtime id of a registry agent. */
export function registryRuntimeId(registryId: string): string {
    return `${PREFIX}${registryId}`;
}

/** The registry id of a registry agent's runtime id, or null for any other runtime id. */
export function registryIdOfRuntime(runtimeId: string): string | null {
    if (!runtimeId.startsWith(PREFIX) || runtimeId === ACP_REGISTRY_ALLOW_TOKEN) return null;
    const id = runtimeId.slice(PREFIX.length);
    return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(id) ? id : null;
}
