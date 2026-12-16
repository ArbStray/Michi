/**
 * edit_skill: a chat creates, replaces or deletes a skill in the user's skill
 * library, or turns a built-in skill on or off, once the user approves the
 * change on its single-use card. The card shows the whole SKILL.md; the
 * change lands only if the skill still reads what the card showed. A skill
 * with bundled files is deleted by hand in Skills, where they can be seen.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isValidSkillName } from 'michi-shared';
import { getBuiltinSkill } from '../services/skills/builtin';
import { getLibrarySkill, readLibrarySkillContent } from '../services/skills/library';
import { createLibrarySkill, deleteLibrarySkill, setBuiltinSkillEnabled, SkillLibraryError, updateLibrarySkill, validateLibrarySkillContent } from '../services/skills/manage';
import { skillLibraryRoot, skillsAvailable } from '../services/skills/paths';
import { chatEditConflict, chatEditNote, declinedChatEdit, quotedChangeText, requireChatEdit, requireSameChatEditTurn, type ChatEditCaller } from './chatEditApproval';
import type { HostApprover } from './hostApproval';
import { CodedToolError, codedErrorResult, jsonResult, type McpTextResult } from './tools/types';

export const EDIT_SKILL_TOOL = 'edit_skill';

export async function editSkillTool(caller: ChatEditCaller, raw: unknown, approve: HostApprover): Promise<McpTextResult> {
  try {
    const asked = requireChatEdit(caller);
    const { nodeId } = asked;
    // Local chats and authenticated remote-owner chats share this host library.
    // Cloud has no per-owner filesystem, just as /skills/library's localOnlyGuard requires.
    if (!skillsAvailable()) return codedErrorResult('UNAVAILABLE', 'The skill library cannot be changed on this backend.');
    const args = raw as { action?: unknown; name?: unknown; content?: unknown } | null;
    if (!args || typeof args !== 'object' || Array.isArray(args)
      || Object.keys(args).some(key => !['action', 'name', 'content'].includes(key))
      || typeof args.name !== 'string' || !isValidSkillName(args.name)
      || !['create', 'update', 'delete', 'enable', 'disable'].includes(String(args.action))) {
      return codedErrorResult('INVALID_ARGUMENT', 'Pass an action and a valid skill name; only create/update accept complete SKILL.md content.');
    }
    const { name } = args;
    const action = args.action as 'create' | 'update' | 'delete' | 'enable' | 'disable';
    const editsText = action === 'create' || action === 'update';
    if (editsText ? typeof args.content !== 'string' : args.content !== undefined) {
      return codedErrorResult('INVALID_ARGUMENT', 'Only create/update require content; no bundled files are accepted.');
    }
    const builtin = action === 'enable' || action === 'disable';
    const snapshot = () => builtin ? getBuiltinSkill(name) : getLibrarySkill(name);
    const current = snapshot();
    if (action !== 'create' && !current) return codedErrorResult('NOT_FOUND', 'The skill was not found.');
    if (action === 'create' && fs.existsSync(path.join(skillLibraryRoot(), name))) {
      return codedErrorResult('CONFLICT', 'A library entry already uses this name.');
    }
    const before = builtin ? getBuiltinSkill(name)?.content ?? null : readLibrarySkillContent(name);
    if (editsText) validateLibrarySkillContent(name, args.content as string);
    const hasBundledFiles = () => fs.readdirSync(path.join(skillLibraryRoot(), name)).some(file => file !== 'SKILL.md');
    if (action === 'delete' && hasBundledFiles()) {
      return codedErrorResult('REFUSED', 'This skill has bundled files. Delete it manually in Skills so those files can be reviewed.');
    }
    if ((action === 'update' && before === args.content)
      || (builtin && current?.enabled === (action === 'enable'))) return jsonResult({ status: 'unchanged' });
    const verb = action[0].toUpperCase() + action.slice(1);
    const lines = [...chatEditNote(nodeId), `Action: ${verb} ${builtin ? 'built-in' : 'library'} skill`, `Name: ${name}`];
    if (action === 'create') lines.push(`SKILL.md: ${quotedChangeText(args.content as string)}`);
    if (action === 'update') lines.push(`SKILL.md: ${quotedChangeText(before!)} → ${quotedChangeText(args.content as string)}`);
    if (action === 'delete') lines.push(`SKILL.md (removed): ${quotedChangeText(before!)}`);
    const approval = await approve({
      toolName: EDIT_SKILL_TOOL, title: `${verb} skill “${name}”?`, lines, approveLabel: action === 'update' ? 'Save' : verb,
      presentation: { verb, subject: name, ...(action === 'delete' ? { danger: true } : {}) },
    });
    if (!approval.approved) return declinedChatEdit(approval);
    requireSameChatEditTurn(caller, asked);
    if (!skillsAvailable()) return codedErrorResult('UNAVAILABLE', 'The skill library is no longer available.');
    const now = snapshot();
    const contentNow = builtin ? getBuiltinSkill(name)?.content ?? null : readLibrarySkillContent(name);
    if (JSON.stringify(now) !== JSON.stringify(current) || contentNow !== before
      || (action === 'create' && fs.existsSync(path.join(skillLibraryRoot(), name)))
      || (action === 'delete' && hasBundledFiles())) return chatEditConflict();
    switch (action) {
      case 'create': createLibrarySkill(name, args.content as string); break;
      case 'update': updateLibrarySkill(name, { content: args.content as string }); break;
      case 'delete': deleteLibrarySkill(name); break;
      case 'enable': case 'disable': setBuiltinSkillEnabled(name, action === 'enable'); break;
    }
    return jsonResult({ status: action === 'create' ? 'created' : action === 'delete' ? 'deleted' : action === 'update' ? 'updated' : action === 'enable' ? 'enabled' : 'disabled', name });
  } catch (error) {
    if (error instanceof CodedToolError || error instanceof SkillLibraryError) return codedErrorResult(error.code, error.message);
    return codedErrorResult('UNAVAILABLE', 'Could not change the skill. Check its current value before trying again.');
  }
}
