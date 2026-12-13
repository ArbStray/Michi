import type { AgentStatus, ChatPermissionChoice, ChatPermissionMode } from 'michi-shared';

export const PERMISSION_CHOICES: ReadonlyArray<{ mode: ChatPermissionMode; label: string; description: string }> = [
  { mode: 'ask', label: 'Ask', description: 'Asks before changes; read-only tools run automatically.' },
  { mode: 'trust', label: 'Trust', description: 'Approves tool requests; keeps the runtime’s sandbox.' },
  { mode: 'yolo', label: 'YOLO', description: 'Approves tools and uses full access where supported.' },
];

/** Approve for me on top of Ask (Kiro V3, Pi); listed after Ask where a runtime supports it. */
const APPROVE_FOR_ME_CHOICE = {
  mode: 'approve' as const, label: 'Approve for me',
  description: 'Edits inside the workspace run automatically; anything else asks. On Kiro V3, read-only shell commands do too, and its classifier approves routine work.',
};

export const ORDERED_PERMISSION_CHOICES: ReadonlyArray<{ mode: ChatPermissionChoice; label: string; description: string }> = [
  PERMISSION_CHOICES[0], APPROVE_FOR_ME_CHOICE, ...PERMISSION_CHOICES.slice(1),
];

/** Legacy mode normalization. Crew's actual approval policy lives in its Gateway. */
const NO_YOLO_RUNTIME_IDS = new Set(['kiro', 'crew', 'pi', 'antigravity']);

export function supportsChatYolo(runtimeId: string): boolean {
  return chatPermissionModeForRuntime('yolo', runtimeId) === 'yolo';
}

function displayedPermissionMode(mode: ChatPermissionMode, supportsYolo: boolean): ChatPermissionMode {
  return mode === 'yolo' && !supportsYolo ? 'trust' : mode;
}

export function displayedPermissionChoice(choice: ChatPermissionChoice, supportsYolo: boolean, supportsApprove: boolean): ChatPermissionChoice {
  if (choice === 'approve') return supportsApprove ? 'approve' : 'ask';
  return displayedPermissionMode(choice, supportsYolo);
}

/** Preserve saved choices; present legacy YOLO as its equivalent on this runtime. */
export function chatPermissionModeForRuntime(mode: ChatPermissionMode, runtimeId: string): ChatPermissionMode {
  return displayedPermissionMode(mode, !NO_YOLO_RUNTIME_IDS.has(runtimeId));
}

/** Runtimes whose Backend reports Approve for me (Kiro V3, Pi). */
export function approveForMeRuntimeIds(status: Pick<AgentStatus, 'availableRuntimes'> | null | undefined): string[] {
  return (status?.availableRuntimes ?? []).filter((runtime) => runtime.approveForMe === true).map((runtime) => runtime.id);
}

/**
 * The choice a chat shows and runs with on its runtime. Approve for me is
 * Ask with the runtime's own approval rules, so a runtime without it shows (and is) Ask.
 */
export function chatPermissionChoiceForRuntime(choice: ChatPermissionChoice, runtimeId: string, approveForMe: boolean): ChatPermissionChoice {
  return displayedPermissionChoice(choice, supportsChatYolo(runtimeId), approveForMe);
}
