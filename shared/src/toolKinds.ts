/**
 * Michi's one vocabulary for what a tool call is and where it is in its life,
 * on the `kind` and `status` of every `tool_call` / `tool_call_update` event.
 *
 * Kinds are ACP's ToolKind (agentclientprotocol.com, schema `ToolKind`):
 * read, edit, delete, move, search, execute, think, fetch, switch_mode, other.
 * Michi adds one, `subagent`, for a call that runs another agent (ACP has
 * none; Kiro V3 delegation and codex spawnAgent report it as such).
 *
 * Statuses are ACP's ToolCallStatus lifecycle: a call opens `pending` (its
 * input may still stream, or it waits for approval), may move to
 * `in_progress` while it runs, and ends `completed` or `failed`. Michi adds
 * one end, `declined`: the call's approval was turned down, so it did not
 * run and nothing failed (codex reports it as its own status; Claude, Pi and
 * ACP agents report a failure, which their adapter's approval gate marks
 * through ToolCallEventsOptions.declined; the frontend shows it as a calm
 * denial, never a failure). Michi's projection adds
 * `interrupted` when a turn ends under a running call (turnProjection
 * finalizeMessage); no runtime sends it.
 *
 * The runtime layer (runtime/src/core/toolCallEvents.ts) is the only place
 * that maps a runtime's own words onto these. Turns stored before that
 * carry the runtimes' own kinds; upgradeStoredToolKind below reads them as
 * these, and nothing else does.
 *
 * | Runtime    | Native                                   | Kind      |
 * |------------|------------------------------------------|-----------|
 * | ACP agents | ToolKind (Kiro, Crew, agy)               | itself    |
 * | ACP        | `command`                                | execute   |
 * | Claude     | Bash / Read / Edit, MultiEdit, Write,    | execute / read / edit / |
 * |            | NotebookEdit / Grep, Glob / Agent, Task /| search / subagent /     |
 * |            | WebFetch, WebSearch / any other          | fetch / other           |
 * | codex      | commandExecution: read / listFiles,      | read / search /         |
 * |            | search / other; fileChange; webSearch;   | execute; edit; fetch;   |
 * |            | viewImage; spawnAgent; any other item    | read; subagent; other   |
 * | Pi         | bash / read / write, edit / grep, find,  | execute / read / edit / |
 * |            | ls / any other                           | search / other          |
 */

export const TOOL_KINDS = [
  'read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other', 'subagent',
] as const;
export type ToolKind = typeof TOOL_KINDS[number];

export const TOOL_STATUSES = ['pending', 'in_progress', 'completed', 'failed', 'declined'] as const;
export type ToolStatus = typeof TOOL_STATUSES[number];

/** A status that ends the call: completed, failed or declined. */
export function isEndedToolStatus(status: string | undefined): boolean {
  return status === 'completed' || status === 'failed' || status === 'declined';
}

const KINDS: ReadonlySet<string> = new Set(TOOL_KINDS);

export function isToolKind(value: unknown): value is ToolKind {
  return typeof value === 'string' && KINDS.has(value);
}

/**
 * The kind of a runtime's own tool, by the name the runtime calls it (Claude
 * and Pi report names, not kinds). A name not listed is `other`.
 */
const KIND_BY_TOOL_NAME: Readonly<Record<string, ToolKind>> = {
  // Claude Code.
  Bash: 'execute', Read: 'read', Edit: 'edit', MultiEdit: 'edit', Write: 'edit', NotebookEdit: 'edit',
  Grep: 'search', Glob: 'search', Agent: 'subagent', Task: 'subagent', WebFetch: 'fetch', WebSearch: 'fetch',
  // Pi.
  bash: 'execute', read: 'read', write: 'edit', edit: 'edit', grep: 'search', find: 'search', ls: 'search',
  // Antigravity and Kiro, when an ACP update names its tool without a kind.
  read_file: 'read',
};

export function toolKindForName(name: string | undefined): ToolKind {
  return (name && Object.prototype.hasOwnProperty.call(KIND_BY_TOOL_NAME, name) ? KIND_BY_TOOL_NAME[name] : undefined) ?? 'other';
}

/**
 * A runtime's status word as the lifecycle's: codex's camelCase, ACP's
 * `errored`, the older `running` / `error`; codex's `declined` stays its own
 * end. Empty for a word that is none of them (an update that leaves the
 * status as it was).
 */
export function canonicalToolStatus(status: string | undefined): ToolStatus | '' {
  switch (status) {
    case 'pending': return 'pending';
    case 'in_progress': case 'inProgress': case 'running': return 'in_progress';
    case 'completed': return 'completed';
    case 'failed': case 'error': case 'errored': return 'failed';
    case 'declined': return 'declined';
    default: return '';
  }
}

// ---------------------------------------------------------------------------
// Stored turns: the kinds runtimes sent before the runtime layer normalized them
// ---------------------------------------------------------------------------

/** Pi's file tools, which Pi reported as `execute` under their own name. */
const PI_FILE_TOOLS: ReadonlySet<string> = new Set(['read', 'write', 'edit', 'grep', 'find', 'ls']);

/** Codex's own words for a command action: `bash` (a shell line), `glob` (listFiles), `grep` (search). */
const CODEX_KINDS: Readonly<Record<string, ToolKind>> = { bash: 'execute', glob: 'search', grep: 'search' };

function hasCommandInput(inputJson: string | undefined): boolean {
  return !!inputJson && /"(?:command|cmd)"\s*:/.test(inputJson);
}

/**
 * The kind of a tool call as stored, in this vocabulary. Calls stored before
 * the runtime layer normalized kinds carry the runtime's own: Claude's `tool`
 * for every call (its title is the tool's name), codex's `bash` / `glob` /
 * `grep` / `tool`, ACP's `command`, Pi's `execute` for every call (its
 * title is the tool's name), and none at all from some ACP agents (title
 * `read_file`) or on an update of a call the stream never opened. Each is
 * read the way the runtime layer now sends that call: a call without a kind
 * by its name, as toolCallKind does (`bash`, `Read`, `read_file`); one whose
 * name says nothing keeps no kind.
 * A kind already in the vocabulary is kept. Pure and idempotent.
 */
export function upgradeStoredToolKind(tool: { title?: string; kind?: string; inputJson?: string }): ToolKind | undefined {
  const kind = tool.kind;
  const title = (tool.title ?? '').trim();
  if (kind === 'execute' && PI_FILE_TOOLS.has(title) && !hasCommandInput(tool.inputJson)) return toolKindForName(title);
  if (isToolKind(kind)) return kind;
  if (kind && Object.prototype.hasOwnProperty.call(CODEX_KINDS, kind)) return CODEX_KINDS[kind];
  if (kind === 'command') return 'execute';
  if (kind === 'tool') return toolKindForName(title);
  if (!kind) {
    const byName = toolKindForName(title);
    return byName === 'other' ? undefined : byName;
  }
  return 'other';
}

/** A stored tool call with its kind in this vocabulary (see upgradeStoredToolKind); the same object when it already was. */
export function upgradeStoredToolCall<T extends { title?: string; kind?: string; inputJson?: string }>(tool: T): T {
  const kind = upgradeStoredToolKind(tool);
  return kind === tool.kind ? tool : { ...tool, kind };
}
