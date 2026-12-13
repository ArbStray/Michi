import { isRecord } from 'michi-shared';
import type { NormalizedEvent } from '../../contract/events';
import type { ClaudeEnvelope } from './claudeEnvelopeParser';

/** The SDK attaches one output to the envelope without a tool_use_id of its own. */
export function singleToolOutput(env: ClaudeEnvelope, content: unknown[]): Record<string, unknown> | undefined {
  const output = env['tool_use_result'];
  if (!isRecord(output)) return;
  const results = content.filter(block => isRecord(block) && block.type === 'tool_result');
  return results.length === 1 ? output : undefined;
}

export function claudeFileChange(
  name: string | undefined,
  block: Record<string, unknown>,
  output: Record<string, unknown> | undefined,
): Extract<NormalizedEvent, { kind: 'file_change' }> | undefined {
  const toolCallId = block.tool_use_id;
  if (block.is_error || !output || output.staged === true || typeof toolCallId !== 'string' || !toolCallId) return;
  const { filePath: path, originalFile, content, oldString, newString } = output;
  if (typeof path !== 'string' || !path) return;
  const change: Extract<NormalizedEvent, { kind: 'file_change' }> = { kind: 'file_change', path, toolCallId };
  if (name === 'Write') {
    if (typeof content !== 'string' || (output.type !== 'create' && output.type !== 'update')) return;
    change.after = content;
    if (output.type === 'create') change.before = null;
    else if (typeof originalFile === 'string') change.before = originalFile;
    return change;
  }
  if (name !== 'Edit') return;
  if (typeof originalFile !== 'string') return change;
  change.before = originalFile;
  if (typeof oldString !== 'string' || typeof newString !== 'string') return change;
  const index = originalFile.indexOf(oldString);
  if (index < 0) return change;
  if (output.replaceAll === true && originalFile.length > 0) {
    const replaced = originalFile.split(oldString).join(newString);
    change.after = oldString === '' ? newString + replaced + newString : replaced;
  } else {
    change.after = originalFile.slice(0, index) + newString + originalFile.slice(index + oldString.length);
  }
  return change;
}
