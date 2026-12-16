import type { AcpHandlerContext, AcpIncomingRequest, AcpProfile, AcpSessionInfo, AcpSessionOptions, AcpUpdate } from './types';
import { answerElicitation, promptTokenUsage } from './content';
import { normalizeSessionInfo } from './sessionInfo';

/** How a spec-only agent is started; resolved by its owner at each start. */
export interface AcpSpecLaunch {
    /** Read once, by the profile's constructor caller (binaryPath). */
    readonly bin: string;
    /** The argv for one start; receives the cold-start model. */
    args(model?: string): string[];
    /** Cancel watchdog. Default 5 seconds. */
    readonly cancelTimeoutMs?: number;
    /** The agent's whole environment, read at each start. Absent: inherit this process's. */
    env?(): NodeJS.ProcessEnv;
}

export interface AcpSpecProfileOptions {
    readonly runtimeId: string;
    /** Log and startup-mark label; the owner keeps its existing value. */
    readonly logLabel: string;
    /** The agent's name in user-visible errors. */
    readonly displayName: string;
    readonly binaryPath: string;
    readonly cwd: string;
    readonly model?: string;
    readonly launch: AcpSpecLaunch;
}

/**
 * The plain ACP profile: protocol version 1, form elicitation answered with
 * the host's user-input card, config options read as the mode/model catalog,
 * prompt-result `usage` as a token usage summary, and no vendor extension.
 * What an agent does not advertise degrades through its capabilities.
 */
export class AcpSpecProfile implements AcpProfile {
    readonly runtimeId: string;
    readonly logLabel: string;
    readonly displayName: string;
    readonly binaryPath: string;
    readonly cwd: string;
    readonly model?: string;
    readonly protocolVersion = 1;
    readonly requireProtocolVersion = true;
    readonly clientInfo = { name: 'michi', version: '1.0.0' };
    readonly clientCapabilities: Record<string, unknown> = { elicitation: { form: {} } };
    readonly mcpAttach = 'always' as const;
    readonly cancelTimeoutMs: number;
    private readonly launch: AcpSpecLaunch;

    constructor(options: AcpSpecProfileOptions) {
        this.runtimeId = options.runtimeId;
        this.logLabel = options.logLabel;
        this.displayName = options.displayName;
        this.binaryPath = options.binaryPath;
        this.cwd = options.cwd;
        this.model = options.model;
        this.launch = options.launch;
        this.cancelTimeoutMs = options.launch.cancelTimeoutMs ?? 5_000;
    }

    /** Resolved at every start. */
    get spawnArgs(): string[] {
        return this.launch.args(this.model);
    }

    /** The launch's own environment; the host's base environment is not the agent's. */
    spawnEnvironment(): NodeJS.ProcessEnv | undefined {
        return this.launch.env?.();
    }

    /** The caller's metadata as `_meta`. */
    sessionParams(_kind: 'new' | 'load', options: AcpSessionOptions): Record<string, unknown> {
        return options.metadata ? { _meta: { ...options.metadata } } : {};
    }

    normalizeSessionInfo(info: AcpSessionInfo): AcpSessionInfo {
        return normalizeSessionInfo(info);
    }

    /** Token counts of the prompt result, whatever its stop reason. */
    usageSummary(_buffered: Record<string, any> | undefined, promptResult?: Record<string, any>): AcpUpdate | undefined {
        return promptTokenUsage(promptResult?.usage);
    }

    async handleIncomingRequest(msg: AcpIncomingRequest, ctx: AcpHandlerContext): Promise<boolean> {
        if (msg.method !== 'elicitation/create') return false;
        await answerElicitation(msg, ctx);
        return true;
    }
}
