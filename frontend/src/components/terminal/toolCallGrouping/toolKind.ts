import type { ToolCallState } from '../../../state/chatTypes';
import { michiToolName, michiToolPhrase } from '../michiToolCopy';
import { subagentToolInfo } from './subagentTools';
import { parseDetailObject, toolCommand } from './toolInput';
import { memoByTool } from './toolMemo';

export type BucketKey = 'read' | 'edit' | 'write' | 'bash' | 'grep' | 'glob' | 'unknown';

interface BucketDef {
  verb: string;          // "Read", "Edited", "Ran"
  noun: string;          // "file", "command"
}

const BUCKETS: Record<BucketKey, BucketDef> = {
  read:    { verb: 'read',     noun: 'file' },
  edit:    { verb: 'edited',   noun: 'file' },
  write:   { verb: 'created',  noun: 'file' },
  bash:    { verb: 'ran',      noun: 'command' },
  grep:    { verb: 'searched', noun: 'pattern' },
  glob:    { verb: 'listed',   noun: 'path' },
  unknown: { verb: 'used',     noun: 'tool' },
};

/** Counted phrases per toolKind: "read 3 files", "ran 2 SubAgents". */
export const KINDS: Record<BucketKey | 'subagent', BucketDef> = { ...BUCKETS, subagent: { verb: 'ran', noun: 'SubAgent' } };

export type PhraseKind = BucketKey | 'subagent';

/** An MCP tool in any runtime's spelling: `mcp__server__x`, Kiro's `@server/x` (or `Running: @server/x`). */
const MCP_TITLE = /^(?:(?:Running|Completed|Failed|Interrupted): )?(?:mcp__|@[\w.-]+\/)/;

/**
 * ACP's `edit` is any change to a file. Writing a whole file reads as
 * "created": an input that creates the file, or gives its whole text (a call
 * named Write) with nothing it replaces.
 */
function writesWholeFile(tool: ToolCallState): boolean {
  const input = parseDetailObject(tool.inputJson);
  if (input?.command === 'create') return true;
  const replaces = input?.oldStr !== undefined || input?.old_string !== undefined;
  return !replaces && (/^[Ww]rite$/.test(tool.title) || typeof input?.text === 'string');
}

/** ACP's `search` is any search. Listing paths reads as "listed": a call titled for finding or listing files. */
function listsPaths(tool: ToolCallState): boolean {
  return /^(?:Glob|Finding)\b/.test(tool.title) || /^(?:ls|find)$/.test(tool.title);
}

/**
 * What kind of call this is, for its words, counts and icons in every chrome,
 * from the call's ACP kind (shared toolKinds.ts; turns stored before that
 * are read through upgradeStoredToolCall). A shell line is a shell line
 * whatever kind it came with; Michi's and MCP tools are tools.
 */
export const toolKind = memoByTool((tool: ToolCallState): PhraseKind => {
  if (subagentToolInfo(tool)) return 'subagent';
  if (knownToolName(tool) || MCP_TITLE.test(tool.title)) return 'unknown';
  const kind = tool.kind;
  const command = toolCommand(tool);
  if (command && kind !== 'edit' && /\s/.test(command.trim())) return 'bash';
  switch (kind) {
    case 'execute': return 'bash';
    case 'read': return 'read';
    case 'edit': return writesWholeFile(tool) ? 'write' : 'edit';
    case 'search': return listsPaths(tool) ? 'glob' : 'grep';
    default: return 'unknown';
  }
});

/** A Michi tool call's own copy (michiToolCopy): verb, object, and `generic` when its input named nothing. */
/** Kiro's task list tool: its title changes with each call ("Completing #1"), its input does not. */
export const isTaskListCall = memoByTool((tool: ToolCallState): boolean => {
  const input = parseDetailObject(tool.inputJson);
  return !!input && ('completed_task_ids' in input || 'task_list_description' in input || (input.command === 'add' && Array.isArray(input.tasks)));
});

/** A tool Michi has copy for that a runtime reports under another name: Kiro's task list, web fetch and docs lookup. */
function knownToolName(tool: ToolCallState): string | undefined {
  const name = michiToolName(tool.title);
  if (name) return name;
  if (isTaskListCall(tool)) return 'TodoWrite';
  const input = parseDetailObject(tool.inputJson);
  if (/^Fetching web content$/.test(tool.title) && typeof input?.url === 'string') return 'WebFetch';
  if (/^Introspecting$/.test(tool.title)) return 'KiroIntrospect';
  return undefined;
}

export const michiCopy = memoByTool((tool: ToolCallState) => {
  const name = knownToolName(tool);
  return name ? michiToolPhrase(name, parseDetailObject(tool.inputJson) ?? parseDetailObject(tool.detail), tool.output) : undefined;
});

/** A Michi call that hands work to another machine ("Handed to devbox · …"). */
export function handsToAnotherMachine(tool: ToolCallState): boolean {
  return michiCopy(tool)?.verb === 'hand';
}
