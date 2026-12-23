/** Ephemeral requests executed by one window through its existing actions. */
export type ThreadOperation = 'rename' | 'pin' | 'unpin' | 'archive' | 'unarchive' | 'trash' | 'restore';
export type ManageThreadsCommand = {
  kind: 'manage_threads';
  callerNodeId: string;
} & (
  | { target: 'workspace'; operation: 'rename' | 'pin' | 'unpin'; name?: string }
  | { target: 'thread'; operation: ThreadOperation; treeId: string; rootNodeId: string; name?: string; expectedTitle?: string }
);
export type UiCommandRequest = { id: string; expiresAt: number } & (
  | { kind: 'open_url'; url: string }
  | ManageThreadsCommand
);
export type UiCommandAck = { status: 'applied' } | { status: 'failed'; reason: string };

/**
 * Background feed frame (POST /chats/background/subscribe): a UiCommandRequest may be waiting, so a window
 * claims (POST /workspaces/:id/ui-commands/claim). Sent once as the feed opens and again for each new
 * request, to its owner's windows. It carries nothing: the claim alone says for which workspace and tree a
 * window asks. A backend that never sends it is older, and its windows poll.
 */
export const UI_COMMAND_WAITING_EVENT = 'ui_command_waiting';
