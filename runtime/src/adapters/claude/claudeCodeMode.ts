import * as fs from 'node:fs';
import type { NormalizedEvent } from '../../contract/events';
import { truncateToolPayload } from '../../contract/toolPayload';

/**
 * Claude Code's Code Mode (experimental, CLI 2.1.333+): the model writes
 * JavaScript in a `REPL` tool that makes several tool calls in one step.
 * Probed 2026-12-06 with CLI 2.1.337 and SDK 0.3.306:
 *
 * - The CLI reads the switch only from the flag settings' `env` block (the
 *   SDK's `settings` option); in the process environment alone it is ignored.
 * - A session records the mode in its transcript (`{"type":"repl-mode",
 *   "replMode":true}`). The CLI refuses to resume or fork such a session
 *   without Code Mode on; a session started without it resumes either way
 *   and stays without it.
 * - The SDK stream never shows the REPL call: each call its script makes
 *   arrives as an ordinary tool call with a `toolu_cc_` id, grouped under the
 *   API message that ran the script. The script itself is in the transcript
 *   only, written once it has run: the REPL tool_use (its `code`), and each
 *   call it made with `ranByToolUseId` naming that tool_use.
 */
export const CLAUDE_CODE_MODE_ENV = 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE';

/** The tool Code Mode's scripts run in, as the transcript names it. */
export const CLAUDE_CODE_MODE_TOOL = 'REPL';

/** Ids the CLI gives the calls a script makes. */
const SCRIPT_CALL_ID = /^toolu_cc_/;

/** Head of a transcript read for its mode: the CLI writes the marker at session start. */
const MODE_MARKER_BYTES = 256 * 1024;

/** Tail of a transcript read for a script: it is written just before the next model request. */
const SCRIPT_TAIL_BYTES = 8 * 1024 * 1024;

function isModeMarker(line: string): boolean {
  if (!line.includes('"repl-mode"')) return false;
  try {
    const entry = JSON.parse(line) as Record<string, unknown>;
    return entry.type === 'repl-mode' && entry.replMode === true;
  } catch {
    return false;
  }
}

/** Whether the transcript records a session started in Code Mode. */
export async function claudeTranscriptCodeMode(file: string): Promise<boolean> {
  let handle: fs.promises.FileHandle;
  try {
    handle = await fs.promises.open(file, 'r');
  } catch {
    return false;
  }
  try {
    const buffer = Buffer.alloc(MODE_MARKER_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, MODE_MARKER_BYTES, 0);
    return buffer.subarray(0, bytesRead).toString('utf8').split('\n').some(isModeMarker);
  } finally {
    await handle.close();
  }
}

/**
 * What a historical fork's transcript starts with so that it resumes as its
 * source would: for a Code Mode source, its last mode marker and its last
 * record of the API it ran on (without that the CLI refuses a Code Mode
 * session on Bedrock), each naming the fork. Nothing for any other source.
 */
export function claudeCodeModeEntries<T extends { type?: unknown; replMode?: unknown; sessionId?: unknown }>(
  entries: readonly T[], sessionId: string,
): T[] {
  if (!entries.some((entry) => entry.type === 'repl-mode' && entry.replMode === true)) return [];
  return ['repl-mode', 'api-request-route']
    .map((type) => entries.filter((entry) => entry.type === type).at(-1))
    .filter((entry): entry is T => entry !== undefined)
    .map((entry) => ({ ...entry, sessionId }));
}

function readTail(file: string, maxBytes: number): string[] {
  let fd: number;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return [];
  }
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const buffer = Buffer.alloc(size - start);
    const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, start);
    const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n');
    // A read from the middle starts inside a line.
    return start > 0 ? lines.slice(1) : lines;
  } finally {
    fs.closeSync(fd);
  }
}

interface ToolUseBlock { type?: unknown; id?: unknown; name?: unknown; input?: unknown }

function toolUses(entry: Record<string, unknown>): ToolUseBlock[] {
  const message = entry.message as { content?: unknown } | undefined;
  return Array.isArray(message?.content) ? (message.content as ToolUseBlock[]).filter((block) => block?.type === 'tool_use') : [];
}

/**
 * The scripts behind the calls of one API message: the REPL tool_uses that
 * ran `callIds` (by `ranByToolUseId`), else those of the message itself.
 * Empty while the transcript does not have them yet.
 */
export function claudeScriptsFromTranscript(lines: string[], messageId: string, callIds: ReadonlySet<string>): string[] {
  const ranBy = new Set<string>();
  const codeById = new Map<string, string>();
  const ofMessage: string[] = [];
  for (const line of lines) {
    if (!line.includes(CLAUDE_CODE_MODE_TOOL) && !line.includes('ranByToolUseId')) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (entry.type !== 'assistant' || entry.isSidechain === true) continue;
    for (const block of toolUses(entry)) {
      if (block.name === CLAUDE_CODE_MODE_TOOL && typeof block.id === 'string') {
        const code = (block.input as { code?: unknown } | undefined)?.code;
        if (typeof code !== 'string') continue;
        codeById.set(block.id, code);
        if ((entry.message as { id?: unknown }).id === messageId) ofMessage.push(block.id);
      } else if (typeof block.id === 'string' && callIds.has(block.id) && typeof entry.ranByToolUseId === 'string') {
        ranBy.add(entry.ranByToolUseId);
      }
    }
  }
  const ids = ranBy.size > 0 ? [...ranBy] : ofMessage;
  return ids.map((id) => codeById.get(id)).filter((code): code is string => code !== undefined);
}

export interface ClaudeCodeModeScripts {
  /** Every envelope, before the translator: a script's row goes in before the calls it made. */
  observe(envelope: Record<string, unknown>): void;
}

/**
 * The row of each Code Mode script in a turn: a `REPL` tool call, opened
 * before the first call the script makes and given its code once the
 * transcript has it (at the next model request or the turn's result).
 * `transcript` is where the session's transcript is, or null while unknown.
 */
export function claudeCodeModeScripts(transcript: () => string | null, emit: (event: NormalizedEvent) => void): ClaudeCodeModeScripts {
  let messageId: string | null = null;
  /** Rows not yet given their code, by API message id: the row's id and the calls seen. */
  const open = new Map<string, { rowId: string; callIds: Set<string> }>();

  const settle = (final: boolean) => {
    if (open.size === 0) return;
    const file = transcript();
    const lines = file ? readTail(file, SCRIPT_TAIL_BYTES) : [];
    for (const [id, row] of open) {
      const scripts = claudeScriptsFromTranscript(lines, id, row.callIds);
      if (scripts.length === 0 && !final) continue;
      open.delete(id);
      emit({
        kind: 'tool_call_update',
        toolCallId: row.rowId,
        title: CLAUDE_CODE_MODE_TOOL,
        status: 'completed',
        kindType: 'tool',
        toolName: CLAUDE_CODE_MODE_TOOL,
        ...(scripts.length > 0 ? { inputJson: truncateToolPayload({ code: scripts.join('\n\n') }) } : {}),
      });
    }
  };

  return {
    observe(envelope) {
      // A subagent's frames are its own.
      if (envelope.parent_tool_use_id !== null && envelope.parent_tool_use_id !== undefined) return;
      if (envelope.type === 'result') {
        settle(true);
        messageId = null;
        return;
      }
      if (envelope.type !== 'stream_event') return;
      const event = envelope.event as Record<string, unknown> | undefined;
      if (event?.type === 'message_start') {
        // The script before this request has run, and its entries are written.
        settle(false);
        const id = (event.message as { id?: unknown } | undefined)?.id;
        messageId = typeof id === 'string' ? id : null;
        return;
      }
      if (event?.type !== 'content_block_start' || !messageId) return;
      const block = event.content_block as ToolUseBlock | undefined;
      if (block?.type !== 'tool_use' || typeof block.id !== 'string' || !SCRIPT_CALL_ID.test(block.id)) return;
      const row = open.get(messageId);
      if (row) {
        row.callIds.add(block.id);
        return;
      }
      const rowId = `${messageId}:script`;
      open.set(messageId, { rowId, callIds: new Set([block.id]) });
      emit({
        kind: 'tool_call', toolCallId: rowId, title: CLAUDE_CODE_MODE_TOOL, status: 'in_progress',
        kindType: 'tool', detail: '', toolName: CLAUDE_CODE_MODE_TOOL,
      });
    },
  };
}
