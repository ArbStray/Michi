import { isPermissionOptionId } from '../contract/permissions';
import { ownerMode, type RuntimeSessionOwner } from '../contract/types';

// Interactions keep their numeric protocol IDs, but must not reuse an ID when
// a node gets a replacement/restored Session: the host answers a request by
// its ID alone. The timestamp seed also keeps a renderer's old replies apart
// from requests after a backend restart.
let lastInteractionRequestId = Date.now() * 1_000;

/** A request ID no session of this process, or of an earlier one, has used. */
export function nextInteractionRequestId(): number {
  lastInteractionRequestId = Math.max(lastInteractionRequestId + 1, Date.now() * 1_000);
  if (!Number.isSafeInteger(lastInteractionRequestId)) throw new Error('Interaction request ID exhausted');
  return lastInteractionRequestId;
}

/** respondToPermission's check: one of the four option ids, and never allow_session for a headless owner. */
export function assertPermissionAnswer(owner: RuntimeSessionOwner, optionId: string): void {
  if (!isPermissionOptionId(optionId) || (optionId === 'allow_session' && ownerMode(owner) === 'headless')) {
    throw new Error('Invalid permission option');
  }
}

interface PendingPermission {
  resolve: (answer: string | null) => void;
  timer: NodeJS.Timeout;
  toolName?: string;
  forced?: boolean;
}

/** One session's pending approvals. Only expiry withdraws the card from its originating turn. */
export class PendingPermissions extends Map<number, PendingPermission> {
  register(requestId: number, options: {
    timeoutMs: number;
    onTimeout: () => void;
    signal?: AbortSignal;
    toolName?: string;
    forced?: boolean;
  }): Promise<string | null> {
    const { signal, toolName, forced, timeoutMs, onTimeout } = options;
    if (signal?.aborted) return Promise.resolve(null);
    return new Promise((resolve) => {
      const onAbort = () => this.cancel(requestId);
      const timer = setTimeout(() => {
        this.cancel(requestId);
        onTimeout();
      }, timeoutMs);
      this.set(requestId, {
        toolName, ...(forced ? { forced } : {}), timer,
        resolve(answer) {
          signal?.removeEventListener('abort', onAbort);
          resolve(answer);
        },
      });
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  answer(owner: RuntimeSessionOwner, requestId: number, optionId: string): void {
    assertPermissionAnswer(owner, optionId);
    this.settle(requestId, optionId);
  }

  cancel(requestId: number): void {
    this.settle(requestId, null);
  }

  cancelAll(): void {
    for (const id of this.keys()) this.cancel(id);
  }

  private settle(requestId: number, answer: string | null): void {
    const pending = this.get(requestId);
    if (!pending) return;
    this.delete(requestId);
    clearTimeout(pending.timer);
    pending.resolve(answer);
  }
}
