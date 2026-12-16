import fs from 'node:fs';
import { invisibleSlot, slot } from 'michi-shared';
import type { AgentCapabilities, RuntimeAvailability } from '../../contract/types';
import { isRunnableFile } from '../../core/executableLookup';
import type { AcpAgentFlavor } from '../kiro/acpAgentFlavor';
import type { AcpAgentRuntime } from '../kiro/AcpAgentRuntime';
import { createAcpPresetRuntime, type AcpPresetRuntimeOptions } from '../kiro/acpPreset';
import type { KiroDescriptorOverride } from '../kiro/kiroDescriptor';
import { receiptCommandLine } from './installer';
import { receiptPaths, type AcpAgentReceipt } from './receipts';
import { registryRuntimeId } from './runtimeIds';

/** ACP's error code for a request that needs the user signed in (`auth_required`). */
export const ACP_AUTH_REQUIRED = -32000;

/**
 * What the runtime saw of the agent's sign-in: `signedOut` once it answered
 * a request with auth_required, cleared when a session next opens.
 */
export interface RegistryAuthState {
    signedOut: boolean;
}

export interface AcpRegistryRuntimeOptions extends AcpPresetRuntimeOptions {
    /** `<MICHI_DATA_DIR>/acp-agents`. */
    root: string;
    receipt: AcpAgentReceipt;
    /** Runs an npx agent's bin script. */
    nodeBin: string;
    /** The host's agent environment; the registry entry's variables go over it. */
    spawnEnv: () => NodeJS.ProcessEnv;
}

export type AcpRegistryRuntime = AcpAgentRuntime & {
    /** The install this instance launches; an update registers a new instance. */
    readonly receipt: AcpAgentReceipt;
    readonly authState: RegistryAuthState;
};

const isTrue = (value: unknown): boolean => value === true;
const capability = (receipt: AcpAgentReceipt, key: string): Record<string, unknown> => {
    const value = receipt.initialize.agentCapabilities[key];
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
};

/**
 * Michi's ACP tool names for ACP's tool kinds, so a request can be granted
 * by what it does. A kind ACP leaves open (other, think, delete, move)
 * names nothing: the request is asked as an unnamed tool.
 */
const KIND_TOOL_NAMES: Readonly<Record<string, string>> = {
    execute: 'bash', read: 'read', edit: 'edit', search: 'grep', fetch: 'web_fetch',
};

/**
 * A registry agent as a flavor of the ACP preset: the host's whole preamble
 * in the first message (standard ACP has no system prompt), metadata through
 * Michi's tools, session titles from `session_info_update`, a lost native
 * session rebuilt from the host's history, image blocks only when the agent
 * declares image prompts, no warm sessions, no host commands, tool names from
 * ACP tool kinds, sign-in from ACP's auth_required code, and the prompt's
 * settlement as the cancel ack (the spec requires stopReason cancelled).
 * Nothing here is Kiro's: no `_kiro` methods, `_meta.kiro` or Kiro names.
 */
export function registryAgentFlavor(receipt: AcpAgentReceipt, authState: RegistryAuthState): AcpAgentFlavor {
    const prompt = capability(receipt, 'promptCapabilities');
    const methods = receipt.initialize.authMethods.map((method) => method.name ?? method.id).filter(Boolean);
    return {
        hostPorts: [],
        prompt: {
            firstMessage: (host, input) => host.prompt.preamble(input),
            metadataChannel: 'tools',
        },
        sessionInfoEvents: (update) => typeof update.title === 'string' && update.title.trim()
            ? [{ kind: 'title', title: update.title.trim() }] : [],
        nativeSessions: { replaceable: true },
        promptImages: isTrue(prompt.image) ? 'always' : 'resourceLink',
        warmSessions: false,
        hostCommands: [],
        tools: {
            name: (toolCall) => typeof toolCall?.kind === 'string' ? KIND_TOOL_NAMES[toolCall.kind] : undefined,
            // The agent's own MCP naming is unknown: no tool is read as an MCP server's.
            mcpName: () => undefined,
        },
        signIn: {
            matches(error) {
                const signedOut = typeof error !== 'string' && error.code === ACP_AUTH_REQUIRED;
                if (signedOut) authState.signedOut = true;
                return signedOut;
            },
            message: `${receipt.name} is not signed in.${methods.length ? ` Sign in with ${methods.join(' or ')} as ${receipt.name} describes, then try again.` : ' Sign in as its documentation describes, then try again.'}`,
        },
        sessionAnchors: false,
        cancelAck: { kind: 'prompt-settlement' },
        metersUsage: false,
        sessionMetadata() {
            authState.signedOut = false;
            return undefined;
        },
    };
}

/** The descriptor's override: what the initialize response declares, nothing probed. */
export function registryDescriptorOverride(receipt: AcpAgentReceipt): KiroDescriptorOverride {
    const loadSession = isTrue(receipt.initialize.agentCapabilities.loadSession);
    return {
        harness: {
            steer: invisibleSlot('Standard ACP has no steering; a busy send waits for the next turn'),
            compact: invisibleSlot('Standard ACP has no compact command'),
            sessionFork: invisibleSlot('Michi replays history into a new session'),
            subagents: invisibleSlot(),
            usage: slot('inferred', 'projected', 'session/prompt usage: token counts, when the agent reports them'),
            permissions: slot('native', 'native', 'session/request_permission'),
            nativeResume: loadSession
                ? slot('native', 'native', 'session/load (initialize declares loadSession)')
                : invisibleSlot('initialize does not declare loadSession; Michi replays history'),
        },
        toolDelivery: 'mcp-http',
        titles: 'native-update',
        run: null,
    };
}

/** Merged over Kiro's capabilities: what initialize declares, the rest off. */
export function registryCapabilities(receipt: AcpAgentReceipt): Partial<AgentCapabilities> {
    const loadSession = isTrue(receipt.initialize.agentCapabilities.loadSession);
    const httpMcp = isTrue(capability(receipt, 'mcpCapabilities').http);
    return {
        // No ACP route to mode policies Michi understands.
        modes: false,
        permissions: true,
        // The session's `model` config option, when the agent offers one.
        models: true,
        reasoning: false,
        supportedReasoningLevels: [],
        warmSessions: false,
        nativeResume: loadSession,
        nativeResumeSettings: ['model'],
        workflowLane: false,
        // Michi's tools reach the agent over HTTP MCP only.
        saveContext: httpMcp,
        spawnBranches: httpMcp,
    };
}

/** The installed command is still there and runnable. */
export function registryAgentAvailability(root: string, receipt: AcpAgentReceipt, nodeBin: string): RuntimeAvailability {
    const command = receiptPaths(root, receipt).command;
    if (!fs.existsSync(command)) return { available: false, detail: `${receipt.name} ${receipt.version} is not installed any more; reinstall it from the ACP Registry` };
    if (receipt.kind === 'binary' && !isRunnableFile(command)) return { available: false, detail: `${receipt.name}'s command is not executable` };
    if (receipt.kind === 'npx' && !isRunnableFile(nodeBin)) return { available: false, detail: `Node is not available to run ${receipt.name}` };
    return { available: true };
}

/**
 * An installed registry agent as a runtime `acp-<id>`: the strict ACP
 * profile (standardAcp launch), the generic flavor and a descriptor built
 * from its receipt and initialize response. YOLO runs as Trust
 * (fullAccess false): Michi has no full-access switch on a third-party agent;
 * its requests go through session/request_permission like every ACP agent's.
 * The instance launches the receipt it was made from, so a turn running when
 * an update lands finishes on the old version.
 */
export function createAcpRegistryRuntime(options: AcpRegistryRuntimeOptions): AcpRegistryRuntime {
    const { root, receipt, nodeBin, spawnEnv, ...rest } = options;
    const authState: RegistryAuthState = { signedOut: false };
    const commandLine = receiptCommandLine(root, receipt, nodeBin);
    const runtime = createAcpPresetRuntime({
        id: registryRuntimeId(receipt.id),
        label: receipt.name,
        flavor: registryAgentFlavor(receipt, authState),
        resolveLaunch: () => registryAgentAvailability(root, receipt, nodeBin).available
            ? { standardAcp: true, bin: commandLine.bin, args: () => [...commandLine.args] } : null,
        // Fixed text: it is spliced into a script, and the name comes from the registry.
        missingMessage: 'This ACP Registry agent is not installed; reinstall it from the ACP Registry',
        launch: { standardAcp: true, cancelTimeoutMs: 10_000 },
        descriptorOverride: registryDescriptorOverride(receipt),
        capabilitiesOverride: registryCapabilities(receipt),
        checkAvailability: () => registryAgentAvailability(root, receipt, nodeBin),
        skillRoots: () => [],
        traits: { fullAccess: false, userInstalled: true },
    }, {
        ...rest,
        // The host's agent environment, then what the registry entry sets.
        spawnEnv: () => ({ ...spawnEnv(), ...receipt.env }),
    });
    return Object.assign(runtime, { receipt, authState }) as AcpRegistryRuntime;
}
