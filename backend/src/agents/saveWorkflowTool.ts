/** Save and trust a workflow only after the chat's single-use approval card. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isWorkflowScriptName } from 'michi-shared';
import { callerWorkflowLibrary } from '../services/workflows/callerLibrary';
import { readWorkflowTemplate, saveWorkflowTemplate } from '../services/workflows/library';
import { callsAgent } from '../services/workflows/scriptMeta';
import { ScriptWorkflowError, type ScriptWorkflowService } from '../services/workflows/service';
import { trustWorkflowTemplate } from '../services/workflows/trust';
import { chatEditConflict, chatEditNote, declinedChatEdit, quotedChangeText, requireChatEdit, requireSameChatEditTurn, type ChatEditCaller } from './chatEditApproval';
import type { HostApprover } from './hostApproval';
import { CodedToolError, codedErrorResult, jsonResult, type McpTextResult } from './tools/types';

export const SAVE_WORKFLOW_TOOL = 'save_workflow';
type SaveWorkflowRuns = Pick<ScriptWorkflowService, 'compile' | 'savableScript' | 'markSaved'>;
let configured: SaveWorkflowRuns | null = null;

/** Wired to the existing workflow service at boot; tests supply their own service. */
export function configureSaveWorkflowTool(runs: SaveWorkflowRuns | null): void {
  configured = runs;
}

function personalPath(configDir: string, name: string): string {
  const file = path.join(configDir, 'workflows', `${name}.js`);
  const relative = path.relative(os.homedir(), file);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative) ? `~/${relative}` : file;
}

export async function saveWorkflowTool(caller: ChatEditCaller, raw: unknown, approve: HostApprover,
  runs: SaveWorkflowRuns | null = configured): Promise<McpTextResult> {
  try {
    const asked = requireChatEdit(caller);
    if (!runs) return codedErrorResult('UNAVAILABLE', 'Workflows are not available in this Michi backend.');
    const args = raw as { name?: unknown; location?: unknown; script?: unknown; fromRunId?: unknown } | null;
    if (!args || typeof args !== 'object' || Array.isArray(args)
      || Object.keys(args).some(key => !['name', 'location', 'script', 'fromRunId'].includes(key))
      || typeof args.name !== 'string' || !isWorkflowScriptName(args.name)
      || (args.location !== undefined && args.location !== 'repo' && args.location !== 'personal')
      || (args.script === undefined) === (args.fromRunId === undefined)
      || (args.script !== undefined && typeof args.script !== 'string')
      || (args.fromRunId !== undefined && (typeof args.fromRunId !== 'string' || !/^wfr_[0-9a-f]{24}$/.test(args.fromRunId)))) {
      return codedErrorResult('INVALID_ARGUMENT', 'Pass a valid workflow name, optional location (repo or personal), and exactly one of script or fromRunId.');
    }
    const { name } = args;
    const fromRunId = args.fromRunId as string | undefined;
    const fromRun = fromRunId ? runs.savableScript(asked.ownerUserId, fromRunId, asked.nodeId) : null;
    if (fromRunId && !fromRun) return codedErrorResult('NOT_FOUND', 'No finished workflow run to save in this chat.');
    const script = fromRun?.script ?? (args.script as string);
    const library = callerWorkflowLibrary(asked.ownerUserId, caller.workspaceId);
    const location = args.location ?? (library.roots.workspaceDir ? 'repo' : 'personal');
    if (location === 'repo' ? !library.roots.workspaceDir : !library.roots.configDir) {
      return codedErrorResult('UNAVAILABLE', location === 'repo' ? 'This workspace has no folder.' : 'This backend keeps no personal workflows.');
    }
    const compiled = await runs.compile(asked.ownerUserId, asked.nodeId, script);
    const before = readWorkflowTemplate(library.roots, location, name);
    const target = location === 'repo' ? path.join(library.roots.workspaceDir!, '.michi', 'workflows', `${name}.js`)
      : path.join(library.roots.configDir!, 'workflows', `${name}.js`);
    const exists = () => {
      try { return fs.lstatSync(target); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
    };
    const entry = exists();
    if (entry && (!entry.isFile() || !before)) return codedErrorResult('INVALID_ARGUMENT', 'The destination is not a readable regular workflow file.');
    if (before?.script === script) return jsonResult({ status: 'unchanged' });
    const file = location === 'repo' ? `.michi/workflows/${name}.js` : personalPath(library.roots.configDir!, name);
    const roles = { ...compiled.roles };
    if (callsAgent(compiled.body) && compiled.allRoles['']) roles['Fallback for unnamed steps'] = compiled.allRoles[''];
    const agents = Object.entries(roles).map(([role, value]) => {
      const access = value.access === 'read-only' ? 'Read-only' : value.isolation === 'worktree' ? 'Write in a worktree' : 'Write in this workspace';
      return `${role} ${value.profile.runtimeId} ${value.profile.modelId ?? '(default model)'} · ${access}`;
    });
    const lines = [...chatEditNote(asked.nodeId),
      `Where: ${location === 'repo' ? 'This repo' : 'Just me'} · ${file}`,
      `Steps: ${compiled.meta.phases.map(phase => phase.title).join(', ')}`,
      `Agents: ${agents.join('; ') || 'None'}`,
    ];
    if (readWorkflowTemplate(library.roots, 'builtin', name)) lines.push(`Hides: Built-in /${name}`);
    if (location === 'personal' && readWorkflowTemplate(library.roots, 'repo', name)) lines.push(`Hidden by: /${name} in this repo`);
    lines.push(`Script: ${before ? `${quotedChangeText(before.script)} → ` : ''}${quotedChangeText(script)}`);
    const approval = await approve({
      toolName: SAVE_WORKFLOW_TOOL, title: `Save workflow “/${name}”?`, lines,
      presentation: { verb: 'Save', subject: `/${name}` }, approveLabel: 'Save',
    });
    if (!approval.approved) return declinedChatEdit(approval);
    requireSameChatEditTurn(caller, asked);
    const nowLibrary = callerWorkflowLibrary(asked.ownerUserId, caller.workspaceId);
    if (JSON.stringify(nowLibrary.roots) !== JSON.stringify(library.roots)) return chatEditConflict();
    const now = readWorkflowTemplate(nowLibrary.roots, location, name);
    const entryNow = exists();
    if ((now?.sha256 ?? null) !== (before?.sha256 ?? null)
      || (!!entryNow !== !!entry) || (entryNow && !entryNow.isFile())) return chatEditConflict();
    if (fromRunId && runs.savableScript(asked.ownerUserId, fromRunId, asked.nodeId)?.script !== script) return chatEditConflict();
    const saved = saveWorkflowTemplate(nowLibrary.roots, location, name, script, now?.sha256 ?? null);
    if (!saved.ok) return saved.code === 'template_changed' ? chatEditConflict() : codedErrorResult(saved.code, saved.message);
    trustWorkflowTemplate(asked.ownerUserId, nowLibrary.workspaceId, saved.template);
    if (fromRunId) runs.markSaved(asked.ownerUserId, fromRunId, location);
    return jsonResult({ status: 'saved', name, location, next: `/${name} runs this workflow.` });
  } catch (error) {
    if (error instanceof CodedToolError || error instanceof ScriptWorkflowError) return codedErrorResult(error.code, error.message);
    return codedErrorResult('UNAVAILABLE', 'Could not save the workflow. Check its current value before trying again.');
  }
}
