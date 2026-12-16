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
