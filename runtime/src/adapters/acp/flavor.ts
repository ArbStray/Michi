import type {
    AcpHandlerContext, AcpIncomingNotification, AcpIncomingRequest, AcpInitializeResult,
    AcpPermissionRequest, AcpSessionInfo, AcpSessionOptions, AcpUpdate,
} from './types';

/**
 * Agent-owned protocol extensions over the ACP client. The transport never
 * selects a flavor by runtime identity. Missing hooks use the spec path.
 * Launch, initialize identity and environment are supplied by AcpProfile.
 */
export interface AcpFlavor {
    /**
     * Called after initialize. Return params for `authenticate`, or null/undefined
     * to skip authentication.
     */
    buildAuthenticate?(init: AcpInitializeResult): Record<string, unknown> | null | undefined;
    /** Called at the start of start(). Throw a readable error if binary/auth is missing. */
    preflight?(): void;
    /** Fields added to session/new or session/load params after cwd and mcpServers (e.g. `_meta`). */
    sessionParams?(kind: "new" | "load", options: AcpSessionOptions): Record<string, unknown>;
    /** Adapt session info (from replies and config updates) before the client keeps it. */
    normalizeSessionInfo?(info: AcpSessionInfo): AcpSessionInfo;
    /** Fields added to a selected permission outcome's result, after `outcome`. */
    permissionResultMeta?(request: AcpPermissionRequest, optionId: string): Record<string, unknown>;
    /**
     * The usage_summary a prompt yields before its turn_end, from the metadata
     * buffered for the session and the session/prompt result (whose standard
     * `usage` carries token counts). Undefined: no usage summary.
     */
    usageSummary?(buffered: Record<string, any> | undefined, promptResult?: Record<string, any>): AcpUpdate | undefined;
    /** Transform permission options before they reach the session queue / UI. */
    mapPermissionOptions?(options: unknown[]): unknown[];
    /**
     * Handle an incoming JSON-RPC *request* (has id + method) that the transport
     * does not recognize. Return true if handled (including after an async reply).
     * The transport never drops unknown blocking requests: unhandled ones get
     * JSON-RPC -32601.
     */
    handleIncomingRequest?(msg: AcpIncomingRequest, ctx: AcpHandlerContext): boolean | Promise<boolean>;
    /** Handle a vendor notification (no reply required). Return true if consumed. */
    handleNotification?(msg: AcpIncomingNotification, ctx: AcpHandlerContext): boolean;
    /** Extra processing of each session/update once it is queued or routed (e.g. tracking subagent ownership). */
    onSessionUpdate?(sessionId: string, update: AcpUpdate, ctx: AcpHandlerContext): void;
}
