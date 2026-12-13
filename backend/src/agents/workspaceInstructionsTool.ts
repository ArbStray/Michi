/**
 * update_workspace_instructions: a chat replaces the Instructions of its own
 * workspace (Workspace settings › Instructions) once the user approves the
 * change on its single-use card (agents/hostApproval.ts), in every permission
 * mode. The card shows the instructions as they are and as they would be; the
 * write lands only if they still read what the card showed. Every window then
 * re-reads the workspace, and instructionsInjection.ts gives the workspace's
 * running chats the new text on their next turn.
 *
 * Ordinary chat threads only: Agent Runs, Pages maintenance and the
 * assistant's catalog do not get it.
 */

import { readWritableWorkspaceInstructions, setWorkspaceInstructions } from "../services/repository/workspaceSettings";
import type { HostApprover } from "./hostApproval";
import { declinedApprovalNext } from "./singleUseApproval";
import { codedErrorResult, jsonResult, type McpTextResult } from "./tools/types";

export const WORKSPACE_INSTRUCTIONS_TOOL = "update_workspace_instructions";

export interface WorkspaceInstructionsCaller {
  ownerUserId?: string | null;
  workspaceId: string | null;
}

/** As the card quotes a text: whole, line breaks kept (UserInputBanner reads a quoted change as Was / Now). */
function quoted(text: string): string {
  return `“${text.replace(/\r\n?/g, "\n").trim()}”`;
}

export async function workspaceInstructionsTool(
  caller: WorkspaceInstructionsCaller, args: unknown, approve: HostApprover,
): Promise<McpTextResult> {
  const input = (args ?? {}) as { instructions?: unknown };
  if (typeof input !== "object" || Array.isArray(input) || typeof input.instructions !== "string") {
    return codedErrorResult("INVALID_ARGUMENT", "Pass the complete new instructions as text; an empty string removes them.");
  }
  const userId = caller.ownerUserId ?? undefined;
  const target = caller.workspaceId ? readWritableWorkspaceInstructions(caller.workspaceId, userId) : null;
  if (!caller.workspaceId || !target) {
    return codedErrorResult("UNAVAILABLE", "This conversation's workspace has no Instructions to change (archived, in Trash or Michi's own).");
  }
  const next = input.instructions.trim() ? input.instructions : null;
  const current = target.instructions;
  if (next === current) return jsonResult({ status: "unchanged" });

  const verb = current === null ? "Add instructions" : next === null ? "Remove instructions" : "Change instructions";
  const approval = await approve({
    toolName: WORKSPACE_INSTRUCTIONS_TOOL,
    title: `${verb} for “${target.name}”?`,
    lines: [current === null ? `Instructions: ${quoted(next!)}`
      : next === null ? `Instructions (removed): ${quoted(current)}`
      : `Instructions: ${quoted(current)} → ${quoted(next)}`],
    approveLabel: next === null ? "Remove" : "Save",
    presentation: { verb, subject: target.name },
  });
  if (!approval.approved) {
    if (approval.reason === "unavailable") {
      return codedErrorResult("APPROVAL_UNAVAILABLE", "this runtime cannot ask the user for approval; the instructions were not changed");
    }
    return jsonResult({
      status: "declined",
      ...(approval.note ? { userNote: approval.note } : {}),
      next: declinedApprovalNext(approval.reason, "the instructions were not changed"),
    });
  }

  // The card may have waited minutes: write only over what it showed.
  const write = setWorkspaceInstructions(caller.workspaceId, current, next, userId);
  if (write.status === "unavailable") {
    return codedErrorResult("UNAVAILABLE", "The workspace was archived or moved to Trash while the card was open; nothing was saved.");
  }
  if (write.status === "conflict") {
    const result = jsonResult({
      status: "conflict",
      current: write.current,
      next: "The instructions changed while the card was open; nothing was saved. If the change still applies, call again so the user can approve it over the current text.",
    });
    result.isError = true;
    return result;
  }
  return jsonResult({ status: "saved", applies: "Every chat in this workspace, from its next turn." });
}
