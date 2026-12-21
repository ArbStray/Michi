/**
 * A Michi tool's own approval card: single-use, asked by the tool itself
 * rather than by the runtime, so it reaches the user on every runtime (Codex
 * approves Michi's MCP tools itself) and in every permission mode. Trust and
 * YOLO grants never answer it. A Bot task routes the card through its scoped
 * reviewer; outbound still requires the person. No answer approves nothing.
 * Every runtime asks through its ask_user channel, Pi included
 * (agents/pi/piAskUser.ts). The scheduled job changes
 * (agents/scheduledJobTools.ts) and delete_artifact (agents/artifactTools.ts)
 * ask through it.
 *
 * The runtime's own prompt for such a tool would be a second card for the
 * same call, so permissionPolicy.ts lets delete_artifact through at the
 * runtime level.
 */

import { askUserSingleUseApproval, type ApprovalPresentation, type AskUser, type SingleUseApprovalResult } from "./singleUseApproval";
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ApprovalCall } from 'michi-shared';

const activeCall = new AsyncLocalStorage<ApprovalCall>();

/** Concurrent host calls must attach their own exact arguments to their cards. */
export function withHostApprovalCall<T>(call: ApprovalCall, run: () => T): T {
  return activeCall.run(call, run);
}

export interface HostApprovalRequest {
  /** The tool asking. */
  toolName: string;
  title: string;
  /** One fact per line; a long text, when shown, comes last. */
  lines: string[];
  /** Label of the approving choice ("Delete", "Run now"…). */
  approveLabel: string;
  /** How the card draws it: the action and its subject, the facts as chips; `danger` for a delete. */
  presentation?: ApprovalPresentation;
}

export type HostApprovalResult = SingleUseApprovalResult;

export type HostApprover<Request extends HostApprovalRequest = HostApprovalRequest> = (request: Request) => Promise<HostApprovalResult>;

/** The label of the declining choice on every card. */
const DECLINE_LABEL = "Cancel";

/**
 * Approval through the runtime's Michi-owned ask_user channel, under
 * `header`; askUserSingleUseApproval decides what the answer means.
 */
export function askUserApprover<Request extends HostApprovalRequest>(askUser: AskUser | undefined, header: string): HostApprover<Request> {
  return (request) => {
    // Only a Bot task's call carries its exact arguments (withHostApprovalCall); an ordinary card is unchanged.
    const call = activeCall.getStore();
    return askUserSingleUseApproval(askUser, {
      question: `${request.title}\n${request.lines.join("\n")}`,
      header,
      // The labels say what each choice does; the card needs no notes under them.
      approve: { label: request.approveLabel },
      decline: { label: DECLINE_LABEL },
      ...(call ? { presentation: { ...request.presentation, call } } : request.presentation ? { presentation: request.presentation } : {}),
    });
  };
}
