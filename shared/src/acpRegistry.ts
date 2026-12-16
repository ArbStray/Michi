/**
 * The ACP Registry routes' wire shapes (backend/src/routes/acpRegistry.ts):
 * agents from the ACP Registry a user installs as Michi runtimes `acp-<id>`
 * on the Backend that runs the chat. Phase 1 has no UI; Settings reads these
 * in phase 2.
 */

/** Why a listed agent cannot be installed on this Backend's platform. */
export type AcpRegistryNotInstallableReason = 'no_sha256' | 'no_build_for_platform' | 'uvx_unsupported' | 'npx_unpinned';

export type AcpRegistryInstallKind = 'binary' | 'npx';

/** An install or update in the background, as a client polls it. */
export type AcpRegistryJobPhase = 'downloading' | 'verifying' | 'starting' | 'installed' | 'failed';
export type AcpRegistryJobFailure = 'sha256_mismatch' | 'download_failed' | 'extract_rejected' | 'initialize_failed';

/** Why an install or update needs the user's confirmation. */
export type AcpRegistryConfirmationReason = 'first_install' | 'host_changed' | 'kind_changed';

export interface AcpRegistryJob {
  agentId: string;
  action: 'install' | 'update';
  version: string;
  phase: AcpRegistryJobPhase;
  receivedBytes?: number;
  totalBytes?: number;
  startedAt: number;
  endedAt?: number;
  failure?: { reason: AcpRegistryJobFailure | 'internal'; message: string };
}

export interface AcpRegistryInstalled {
  version: string;
  kind: AcpRegistryInstallKind;
  installedAt: number;
  /** The registry lists a newer version that installs here; nothing installs until the user asks. */
  updateAvailable: boolean;
  latestVersion?: string;
  /** The update would need a new confirmation. */
  reconfirm?: AcpRegistryConfirmationReason;
}

export interface AcpRegistryAgentView {
  id: string;
  /** `acp-<id>`. */
  runtimeId: string;
  name: string;
  /** The registry's version, or the installed one for an agent the registry no longer lists. */
  version: string;
  description?: string;
  icon?: string;
  authors: string[];
  license?: string;
  licenseUrl?: string;
  repository?: string;
  website?: string;
  /** False for an installed agent the registry no longer lists. */
  listed: boolean;
  distributions: Array<'binary' | 'npx' | 'uvx'>;
  installable: boolean;
  notInstallableReason?: AcpRegistryNotInstallableReason;
  installKind?: AcpRegistryInstallKind;
  /** Where an install downloads from, as the confirmation names it. */
  downloadHost?: string;
  installed?: AcpRegistryInstalled;
  job?: AcpRegistryJob;
}

export interface AcpRegistryListResponse {
  /** This Backend's registry platform; null where the registry has no builds. */
  platform: string | null;
  /** When the index was fetched; null when none could be. */
  fetchedAt: number | null;
  /** The last fetch failed; the list is from the cached index (or empty). */
  fetchError?: string;
  agents: AcpRegistryAgentView[];
}

export interface AcpRegistryAgentStatus {
  id: string;
  runtimeId: string;
  name: string;
  version: string;
  kind: AcpRegistryInstallKind;
  /** What the agent declared in ACP initialize when it was installed. */
  authMethods: Array<{ id: string; name?: string; description?: string }>;
  /** ready: it runs; needs_sign_in: it answered auth_required; unavailable: its files are gone or it is not registered. */
  state: 'ready' | 'needs_sign_in' | 'unavailable';
  detail?: string;
  job?: AcpRegistryJob;
}

/** A refused request's `code` (with `error`, the reason in words). */
export type AcpRegistryErrorCode =
  | 'acp_registry_disabled' | 'registry_unavailable' | 'not_found' | 'not_installable' | 'already_installed'
  | 'not_installed' | 'up_to_date' | 'job_running' | 'confirmation_required';

/** 409 confirmation_required: what the user confirms. */
export interface AcpRegistryConfirmationRequired {
  error: string;
  code: 'confirmation_required';
  reason: AcpRegistryConfirmationReason;
  downloadHost: string;
  installKind: AcpRegistryInstallKind;
}

/**
 * The `code` a chat load answers with when the chat's runtime is a registry
 * agent that is no longer installed on that Backend: its messages stay
 * readable, and it continues once the agent is installed again.
 */
export const RUNTIME_NOT_INSTALLED_CODE = 'runtime_not_installed';
