/**
 * Wire surface of the codex app-server protocol — the ONLY protocol import
 * for runtime code. The official types come from ./generated (generate-ts,
 * never edited) and the method map from ./generated-methods.gen.ts
 * (runtime/scripts/codex-generated-methods.mjs); the rest is Michi's.
 * Contract baseline: backend/test/contracts/codex.
 */

import { MICHI_MCP_SERVER } from 'michi-shared';
import type { CodexAppServerClient } from './CodexAppServerClient';
import type { McpHttpEndpoint } from '../../contract/mcp';
import type { CodexClientRequestMap, CodexServerNotificationMap, CodexServerRequestMap } from './generated-methods.gen';
import type { JsonValue } from './generated/serde_json/JsonValue';
import type { UserInput } from './generated/v2/UserInput';

// Root types, and the v2 ones as the `v2` namespace: five names exist in both.
export type * from './generated';
export type * from './generated-methods.gen';
// The generated index leaves serde_json/ out.
export type { JsonValue };

export type CodexClientMethod = keyof CodexClientRequestMap;
/** What `method` takes and answers, from the generated ClientRequest union. */
export type ParamsOf<M extends CodexClientMethod> = CodexClientRequestMap[M]['params'];
export type ResultOf<M extends CodexClientMethod> = CodexClientRequestMap[M]['result'];

export type CodexServerRequestMethod = keyof CodexServerRequestMap;
export type ServerRequestParamsOf<M extends CodexServerRequestMethod> = CodexServerRequestMap[M]['params'];
export type ServerRequestResultOf<M extends CodexServerRequestMethod> = CodexServerRequestMap[M]['result'];

export type CodexNotificationMethod = keyof CodexServerNotificationMap;
export type NotificationParamsOf<M extends CodexNotificationMethod> = CodexServerNotificationMap[M]['params'];

/** A JSON object param (thread `config`, `outputSchema`) as the generated types name it. */
export type CodexJsonObject = { [key in string]?: JsonValue };

/**
 * A config or schema Michi builds as a plain record; its values are JSON
 * (JSON.stringify writes it as is), which the record type cannot say.
 */
export function codexJsonObject(value: Readonly<Record<string, unknown>>): CodexJsonObject {
  return value as CodexJsonObject;
}

/** A text item of a turn's `input`. */
export function codexTextInput(text: string): UserInput {
  // schema: TS requires text_elements; protocol.schema.json defaults it to [] and Michi omits it.
  return { type: 'text', text } as UserInput;
}

export const CODEX_SERVER_REQUESTS = {
  commandApproval: 'item/commandExecution/requestApproval',
  fileChangeApproval: 'item/fileChange/requestApproval',
  permissionsApproval: 'item/permissions/requestApproval',
  requestUserInput: 'item/tool/requestUserInput',
  mcpElicitation: 'mcpServer/elicitation/request',
  currentTime: 'currentTime/read',
} as const;

export type CodexRpcId = string | number;

export interface CodexRpcResponse {
  id: CodexRpcId;
  result?: unknown;
  error?: { code: number; message: string };
}
export interface CodexRpcNotification {
  method: string;
  params?: Record<string, unknown>;
}
export type CodexIncoming = Partial<CodexRpcResponse & CodexRpcNotification> & Record<string, unknown>;

export interface CodexModel {
  id: string;
  displayName: string;
  description: string;
  hidden: boolean;
  isDefault: boolean;
  supportedReasoningEfforts: Array<{ reasoningEffort: string; description: string }>;
  defaultReasoningEffort: string;
  /** Speed tiers besides standard (codex 0.163+); absent on older app-servers. */
  serviceTiers?: Array<{ id: string; name: string; description: string }>;
  /** What the model reads: text, image, audio. Absent on older app-servers. */
  inputModalities?: Array<'text' | 'image' | 'audio'>;
}

/** Name of the host's MCP server in a session's Codex config (a frozen external name). */
export const CODEX_HOST_MCP_SERVER = MICHI_MCP_SERVER;

/**
 * Codex features every Michi thread runs with off. `goals` lets the model
 * (create_goal) or a client (thread/goal/set) give a thread an objective that
 * app-server then pursues in turns it starts itself, with the thread's last
 * approval and sandbox policy. Michi does not consume self-started Codex
 * turns (topology.backgroundTurns false), so they would run unseen; codex
 * 0.165 drops the goal tools and the continuation when this is off.
 */
export const CODEX_THREAD_FEATURES_OFF: Readonly<Record<string, false>> = Object.freeze({ goals: false });

/**
 * The `memories` table of a thread config that keeps Codex's own memories out
 * of the thread, for a host that keeps memory itself
 * (RuntimeConfigPort.features.nativeMemory false): none read into it, none
 * generated from it. codex 0.167 stores generate_memories as the memory mode
 * of a thread it starts or forks ('disabled'); `features.memories = false`
 * alone leaves the mode 'enabled'. A resumed thread keeps the mode it started
 * with, whatever the config says, so the adapter also sets it with
 * `thread/memoryMode/set`, which older app-servers lack.
 */
export const CODEX_MEMORIES_OFF: Readonly<Record<string, false>> = Object.freeze({ generate_memories: false, use_memories: false });

/**
 * A structured answer's thread (codexStructured.ts) needs no tool and none of
 * Codex's own instruction blocks: it reads one prompt and answers with JSON.
 * Without these, every call carried about 11k tokens of Codex's base prompt,
 * permission, apps, collaboration and environment blocks and tool schemas
 * (one-turn memory extraction: 14.2k tokens; with them, 6.2k: codex
 * 0.167.0.945, measured 2026-11-09). Codex ignores a key it does not know.
 */
export const CODEX_STRUCTURED_BASE_INSTRUCTIONS =
  'You answer each request with one JSON object that matches the given output schema, and nothing else.';
export const CODEX_STRUCTURED_FEATURES_OFF: Readonly<Record<string, false>> = Object.freeze({
  ...CODEX_THREAD_FEATURES_OFF,
  shell_tool: false, unified_exec: false, view_image: false, image_generation: false, browser_use: false, computer_use: false,
  apps: false, plugins: false, skill_search: false, tool_suggest: false, sleep_tool: false, collaboration_modes: false,
});
export const CODEX_STRUCTURED_CONFIG_OFF: Readonly<Record<string, unknown>> = Object.freeze({
  include_permissions_instructions: false, include_apps_instructions: false, include_collaboration_mode_instructions: false,
  include_environment_context: false, web_search: 'disabled',
});

/**
 * The MCP server names a `config/read` answer defines (the user's, project
 * and managed layers merged for that cwd). app-server is spawned with
 * `-c mcp_servers={}`, but codex 0.165 merges that empty table instead of
 * replacing it, so these servers still start unless a thread disables them.
 */
export function codexConfiguredMcpServers(read: unknown): string[] {
  const servers = (read as { config?: { mcp_servers?: unknown } } | null | undefined)?.config?.mcp_servers;
  return servers && typeof servers === 'object' && !Array.isArray(servers) ? Object.keys(servers) : [];
}

/**
 * `base` (a thread config) with each named server disabled, the host's own
 * server kept as `base` defines it. Only servers the effective config
 * defines can be named: an entry without a transport fails the whole config,
 * so a plugin's server (which config/read does not list) cannot be.
 */
export function codexDisableMcpServers(base: Record<string, unknown>, names: readonly string[]): Record<string, unknown> {
  const baseServers = base.mcp_servers && typeof base.mcp_servers === 'object' && !Array.isArray(base.mcp_servers)
    ? base.mcp_servers as Record<string, unknown> : {};
  const disabled = Object.fromEntries(names
    .filter((name) => name !== CODEX_HOST_MCP_SERVER)
    .map((name) => [name, { enabled: false }]));
  if (Object.keys(disabled).length === 0) return base;
  return { ...base, mcp_servers: { ...disabled, ...baseServers } };
}

/** Servers other than the host's that a thread's `mcpServerStatus/list` reports as not disabled. */
export function codexOpenUserMcpServers(statuses: ReadonlyArray<{ name?: unknown; runtimeStatus?: unknown }>): string[] {
  return codexEnabledMcpServers(statuses).filter(name => name !== CODEX_HOST_MCP_SERVER);
}

export interface CodexMcpStatus {
  name?: unknown;
  runtimeStatus?: unknown;
  authStatus?: unknown;
  tools?: unknown;
  toolsError?: unknown;
}

export function codexEnabledMcpServers(statuses: readonly CodexMcpStatus[]): string[] {
  return statuses.filter(status => status.runtimeStatus !== 'disabled').map(status => String(status.name ?? '(unnamed)'));
}

/** Null means the server did not supply the complete thread-scoped list. */
export async function threadMcpServers(client: CodexAppServerClient, threadId: string): Promise<CodexMcpStatus[] | null> {
  const statuses: CodexMcpStatus[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 20; page += 1) {
    const result = await client.request('mcpServerStatus/list', {
      threadId, detail: 'toolsAndAuthOnly', ...(cursor ? { cursor } : {}),
    }) as { data?: unknown; nextCursor?: unknown } | undefined;
    if (!Array.isArray(result?.data)) return null;
    statuses.push(...result.data);
    if (result.nextCursor != null && typeof result.nextCursor !== 'string') return null;
    cursor = result.nextCursor ?? null;
    if (!cursor) return statuses;
  }
  return null;
}

/** Tool-free ephemeral threads must prove isolation before receiving user text. */
export async function checkToolFreeMcp(client: CodexAppServerClient, threadId: string, purpose: 'structured' | 'title'): Promise<void> {
  const statuses = await threadMcpServers(client, threadId);
  if (!statuses) throw new Error(`Codex did not list the ${purpose} thread’s MCP servers`);
  const enabled = codexEnabledMcpServers(statuses);
  if (enabled.length) throw new Error(`Codex ${purpose} thread has enabled MCP servers: ${enabled.join(', ')}`);
}

/** `collaborationMode/list` (experimental API) and the mode kinds turn/start accepts. */
export const CODEX_COLLABORATION_MODE_LIST = 'collaborationMode/list';
export type CodexModeKind = 'plan' | 'default';

export function isCodexModeKind(value: unknown): value is CodexModeKind {
  return value === 'plan' || value === 'default';
}

/** One entry of `collaborationMode/list` (CollaborationModeMask). */
export interface CodexCollaborationModeMask {
  name: string;
  mode: CodexModeKind | null;
  model: string | null;
  reasoning_effort: string | null;
}

/**
 * turn/start `collaborationMode`. Codex keeps the last mode a thread was
 * given, so a session that has chosen one sends it on every turn.
 * `developer_instructions: null` selects the mode's built-in instructions;
 * the thread's own developer instructions still apply.
 */
export function buildCodexCollaborationMode(mode: CodexModeKind, model: string, effort: string | null) {
  return { mode, settings: { model, reasoning_effort: effort, developer_instructions: null } };
}

/**
 * The skills API. `skills/list` answers per cwd without a thread.
 * `skills/extraRoots/set` replaces one list of extra folders for the whole
 * app-server process, which it forgets when it exits. `skills/changed` only
 * says an earlier listing is stale. Michi never sends `skills/config/write`:
 * it writes the user's ~/.codex/config.toml.
 */
export const CODEX_SKILLS_LIST = 'skills/list';
export const CODEX_SKILLS_EXTRA_ROOTS_SET = 'skills/extraRoots/set';
export const CODEX_SKILLS_CHANGED = 'skills/changed';

/** One skill of a `skills/list` answer (SkillMetadata), as Michi reads it. */
export interface CodexSkill {
  /** Plugin skills are named `Plugin:skill`. */
  name: string;
  description: string;
  shortDescription?: string;
  /** Absolute SKILL.md path; a skill in a linked folder is reported by its real path. */
  path: string;
  /** user, repo, system or admin. */
  scope?: string;
  enabled: boolean;
  pluginId?: string;
}

export interface CodexSkillsListing {
  skills: CodexSkill[];
  /** SKILL.md files app-server could not load (SkillErrorInfo). */
  errors: Array<{ path: string; message: string }>;
}

/** The listing for `cwd` in a `skills/list` answer (SkillsListResponse); malformed entries are skipped. */
export function codexSkillsListing(result: unknown, cwd: string): CodexSkillsListing {
  const data = (result as { data?: unknown } | null | undefined)?.data;
  const entries = Array.isArray(data) ? data as Array<Record<string, unknown> | null> : [];
  const entry = entries.find((candidate) => candidate?.cwd === cwd) ?? entries[0];
  const skills: CodexSkill[] = [];
  for (const raw of Array.isArray(entry?.skills) ? entry.skills as Array<Record<string, unknown> | null> : []) {
    if (!raw || typeof raw.name !== 'string' || !raw.name || typeof raw.path !== 'string' || !raw.path) continue;
    skills.push({
      name: raw.name,
      description: typeof raw.description === 'string' ? raw.description : '',
      ...(typeof raw.shortDescription === 'string' && raw.shortDescription ? { shortDescription: raw.shortDescription } : {}),
      path: raw.path,
      ...(typeof raw.scope === 'string' && raw.scope ? { scope: raw.scope } : {}),
      enabled: raw.enabled !== false,
      ...(typeof raw.pluginId === 'string' && raw.pluginId ? { pluginId: raw.pluginId } : {}),
    });
  }
  const errors = (Array.isArray(entry?.errors) ? entry.errors as Array<Record<string, unknown> | null> : [])
    .flatMap((error) => error && typeof error.message === 'string'
      ? [{ path: typeof error.path === 'string' ? error.path : '', message: error.message }]
      : []);
  return { skills, errors };
}

/**
 * Whether `account/read` (GetAccountResponse) says the configured provider
 * needs an OpenAI login that is missing. Providers with their own
 * credentials (Amazon Bedrock, API-key env auth) report
 * `requiresOpenaiAuth: false` or an account; anything unrecognized passes.
 */
export function codexAccountLoginMissing(result: unknown): boolean {
  if (!result || typeof result !== 'object') return false;
  const read = result as { requiresOpenaiAuth?: unknown; account?: unknown };
  return read.requiresOpenaiAuth === true && (read.account === null || read.account === undefined);
}

/** Thread config entry for the session's MCP slot; `endpoint` is the host's (McpSlotProvider.endpoint). */
export function buildCodexMcpConfig(
  endpoint: McpHttpEndpoint,
): Record<string, unknown> {
  return {
    mcp_servers: {
      [CODEX_HOST_MCP_SERVER]: {
        url: endpoint.url,
        // Codex 0.144+ rejects the legacy `auth: "none"` value. An
        // unauthenticated local HTTP MCP omits auth and still requires the
        // headers array to be present, even when empty.
        headers: [],
        // This server is implemented and scoped by Michi itself. Its tools
        // still enforce workspace/user boundaries internally, so Codex should
        // not add a second approval prompt in front of every invocation.
        default_tools_approval_mode: 'approve',
        // A model catalog with supports_search_tool defers every MCP tool
        // behind tool_search. Michi's tools stay in the initial tool list,
        // where its instructions expect them; without deferral this is a no-op.
        omit_tools_from: ['deferred'],
      },
    },
  };
}
