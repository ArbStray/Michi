/**
 * update_user_instructions: a chat replaces Your instructions (Settings ›
 * Your instructions), the text every chat in every workspace is given, once
 * the user approves the change on its single-use card. The card shows the
 * text as it is and as it would be; the write lands only if it still reads
 * what the card showed. The text is private: no result or error repeats it.
 */
import { USER_INSTRUCTIONS_MAX_LENGTH } from 'michi-shared';
import { saveServerPrefs } from '../services/prefsApply';
import { readSettingsPrefs } from '../services/prefsConfig';
import { chatEditConflict, chatEditNote, declinedChatEdit, quotedChangeText, requireChatEdit, requireSameChatEditTurn, type ChatEditCaller } from './chatEditApproval';
import type { HostApprover } from './hostApproval';
import { CodedToolError, codedErrorResult, jsonResult, type McpTextResult } from './tools/types';

export const USER_INSTRUCTIONS_TOOL = 'update_user_instructions';

const held = (prefs: Record<string, unknown>): unknown => prefs.userInstructions ?? '';

export async function userInstructionsTool(
  caller: ChatEditCaller, args: unknown, approve: HostApprover,
): Promise<McpTextResult> {
  try {
    const asked = requireChatEdit(caller);
    if (process.env.MICHI_CLOUD === '1') {
      return codedErrorResult('UNAVAILABLE', 'Your instructions have no account-specific storage on this backend.');
    }
    const input = args as { instructions?: unknown } | null;
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || typeof input.instructions !== 'string' || input.instructions.length > USER_INSTRUCTIONS_MAX_LENGTH) {
      return codedErrorResult('INVALID_ARGUMENT', `Pass the complete instructions as text, up to ${USER_INSTRUCTIONS_MAX_LENGTH} characters; an empty string removes them.`);
    }
    const next = input.instructions;
    const current = held(readSettingsPrefs());
    if (typeof current !== 'string') return codedErrorResult('UNAVAILABLE', 'The saved instructions could not be read.');
    if (next === current) return jsonResult({ status: 'unchanged' });
    const approval = await approve({
      toolName: USER_INSTRUCTIONS_TOOL,
      title: 'Change your instructions?',
      lines: [...chatEditNote(asked.nodeId), `Instructions: ${quotedChangeText(current)} → ${quotedChangeText(next)}`],
      approveLabel: 'Save',
      presentation: { verb: 'Change instructions', subject: 'Your instructions' },
    });
    if (!approval.approved) return declinedChatEdit(approval);
    requireSameChatEditTurn(caller, asked);
    const conflict = new Error('instructions changed');
    try {
      // The same write and effects as Settings (PUT /prefs): open windows read it again.
      await saveServerPrefs({ userInstructions: next }, (prefs) => { if (held(prefs) !== current) throw conflict; });
    } catch (error) {
      if (error === conflict) return chatEditConflict();
      throw error;
    }
    return jsonResult({ status: 'saved', applies: 'New chat sessions in every workspace and runtime. Running sessions keep their current instructions.' });
  } catch (error) {
    if (error instanceof CodedToolError) return codedErrorResult(error.code, error.message);
    return codedErrorResult('UNAVAILABLE', 'Could not save Your instructions; read them in Settings before trying again.');
  }
}
