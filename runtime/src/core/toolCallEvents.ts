/**
 * The one builder of `tool_call` and `tool_call_update` events. Every
 * runtime's translator hands it what its runtime said about a call; it
 * returns the event in Michi's vocabulary (shared toolKinds.ts), so the same
 * call reads the same on every runtime and nothing downstream guesses:
 *
 * - kind: ACP's ToolKind, from the runtime's kind when it reports one
 *   (ACP agents; ACP's `command` is `execute`), else from the tool's name
 *   (Claude, Pi). An update carries a kind only when the runtime states one
 *   that differs from the call's.
 * - status: a call opens `pending` unless it is already over; an update
 *   carries the lifecycle word for the runtime's (empty: unchanged). A call
 *   whose approval Michi turned down (ToolCallEventsOptions.declined) ends
 *   `declined`, whatever the runtime then says of it short of `completed`:
 *   Kiro and Claude report it failed, agy keeps it in_progress.
 * - title: an update carries a title only when it differs from the one the
 *   call shows; otherwise `""`, which leaves the title as it is.
 * - inputJson: the tool's input only, never the runtime's envelope around it.
 *
 * One instance per translator: it remembers each open call's title and kind.
 */
import { canonicalToolStatus, isEndedToolStatus, isToolKind, toolKindForName, type ToolKind } from 'michi-shared';
import type { NormalizedEvent } from '../contract/events';
import { truncateToolPayload } from '../contract/toolPayload';

export type ToolCallEvent = Extract<NormalizedEvent, { kind: 'tool_call' | 'tool_call_update' }>;

export interface ToolCallFields {
  toolCallId: string;
  /** Display text; the runtime's own. */
  title?: string;
  /** The runtime's status word. */
  status?: string;
  /** The runtime's kind word, when it reports kinds (ACP agents, codex's translator). */
  kind?: string;
  toolName?: string;
  mcpServer?: string;
  hostTool?: boolean;
  detail?: string;
  /** The tool's input only: an object, or its JSON text. */
  input?: unknown;
  output?: string;
}

/** Calls remembered at once; the oldest is forgotten past this (a call that never ended). */
const MAX_OPEN_CALLS = 512;

/** The call's ACP kind, from the runtime's kind word or else the tool's name (an MCP server's tool is `other`). */
export function toolCallKind(kind: string | undefined, toolName: string | undefined, mcpServer?: string): ToolKind {
  if (isToolKind(kind)) return kind;
  if (kind === 'command') return 'execute';
  return mcpServer ? 'other' : toolKindForName(toolName);
}

export interface ToolCallEventsOptions {
  /**
   * Whether the adapter's approval gate turned this call down: the user's
   * Deny, a card nobody answered, or the approval policy's deny. Codex says
   * so itself (`declined`); other runtimes report the refusal as a failure.
   */
  declined?: (toolCallId: string) => boolean;
}

export class ToolCallEvents {
  private readonly open = new Map<string, { title: string; kind?: ToolKind }>();

  constructor(private readonly options: ToolCallEventsOptions = {}) {}

  /** The runtime's status word, or `declined` for a call the approval turned down that the runtime does not say completed. */
  private status(fields: ToolCallFields): ReturnType<typeof canonicalToolStatus> {
    const status = canonicalToolStatus(fields.status);
    return status !== 'completed' && status !== '' && this.options.declined?.(fields.toolCallId) ? 'declined' : status;
  }

  /** A call the turn has not shown yet. */
  call(fields: ToolCallFields): ToolCallEvent {
    const status = this.status(fields);
    const kind = toolCallKind(fields.kind, fields.toolName, fields.mcpServer);
    const title = fields.title ?? '';
    this.remember(fields.toolCallId, { title, kind }, status);
    return this.event('tool_call', fields, title, isEndedToolStatus(status) ? status : 'pending', kind);
  }

  /** A change to a call: what changed, and its status. */
  update(fields: ToolCallFields): ToolCallEvent {
    const status = this.status(fields);
    const known = this.open.get(fields.toolCallId);
    // Only a kind the runtime states changes a call's: its name was read when it opened.
    const nextKind = fields.kind !== undefined ? toolCallKind(fields.kind, fields.toolName, fields.mcpServer) : undefined;
    const kind = nextKind !== undefined && nextKind !== known?.kind ? nextKind : undefined;
    const title = fields.title && fields.title !== known?.title ? fields.title : '';
    this.remember(fields.toolCallId, { title: title || known?.title || '', kind: kind ?? known?.kind }, status);
    return this.event('tool_call_update', fields, title, status, kind);
  }

  private remember(id: string, state: { title: string; kind?: ToolKind }, status: string): void {
    this.open.delete(id);
    if (isEndedToolStatus(status)) return;
    this.open.set(id, state);
    if (this.open.size > MAX_OPEN_CALLS) this.open.delete(this.open.keys().next().value as string);
  }

  private event(kind: ToolCallEvent['kind'], fields: ToolCallFields, title: string, status: string, toolKind: ToolKind | undefined): ToolCallEvent {
    const inputJson = truncateToolPayload(fields.input);
    return {
      kind,
      toolCallId: fields.toolCallId,
      title,
      status,
      ...(toolKind ? { kindType: toolKind } : {}),
      ...(fields.detail !== undefined ? { detail: fields.detail } : {}),
      ...(inputJson !== undefined ? { inputJson } : {}),
      ...(fields.output !== undefined ? { output: fields.output } : {}),
      ...(fields.toolName !== undefined ? { toolName: fields.toolName } : {}),
      ...(fields.mcpServer !== undefined ? { mcpServer: fields.mcpServer } : {}),
      ...(fields.hostTool !== undefined ? { hostTool: fields.hostTool } : {}),
    };
  }
}
