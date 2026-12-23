import { randomUUID } from 'node:crypto';
import type { ManageThreadsCommand, UiCommandRequest, UiCommandAck } from 'michi-shared';

export interface UrlOpenScope { workspaceId: string; treeId: string | null; ownerUserId: string | null }
export type UrlOpenRequest = Extract<UiCommandRequest, { kind: 'open_url' }>;
const key = (scope: UrlOpenScope) => JSON.stringify([scope.ownerUserId, scope.workspaceId, scope.treeId]);
type Outcome = UiCommandAck | { status: 'expired'; claimed: boolean };
type Pending = {
  scope: string; request: UiCommandRequest; claimed: boolean;
  finish?: (result: Outcome) => void; timer?: ReturnType<typeof setTimeout>;
};

/** Ephemeral UI commands: one consumer, bounded lifetime, never durable turn replay. */
export class UrlOpenRequests {
  private requests = new Map<string, Pending>();
  private readonly listeners = new Map<() => void, string | null>();
  constructor(private readonly lifetime = 30_000) {}
  /** Calls `waiting` for every request added for this owner (null: the desktop's one user), whatever its workspace. */
  subscribe(ownerUserId: string | null, waiting: () => void): () => void {
    this.listeners.set(waiting, ownerUserId);
    return () => { this.listeners.delete(waiting); };
  }
  private finish(id: string, result: Outcome) {
    const pending = this.requests.get(id);
    if (!pending) return;
    this.requests.delete(id);
    clearTimeout(pending.timer);
    pending.finish?.(result);
  }
  private prune(now: number) {
    for (const [id, pending] of this.requests) {
      if (pending.request.expiresAt <= now) this.finish(id, { status: 'expired', claimed: pending.claimed });
    }
  }
  private add(scope: UrlOpenScope, request: UiCommandRequest, now: number): Pending {
    this.prune(now);
    const scoped = [...this.requests.values()].filter(p => p.scope === key(scope));
    if (scoped.length >= 8 || this.requests.size >= 2048
      || (!scoped.length && new Set([...this.requests.values()].map(p => p.scope)).size >= 256)) {
      throw new Error('Too many pending UI requests');
    }
    const pending = { scope: key(scope), request, claimed: false };
    this.requests.set(request.id, pending);
    for (const [waiting, owner] of [...this.listeners]) {
      if (owner !== scope.ownerUserId) continue;
      try { waiting(); } catch { /* One broken feed must not stop the others; its window still polls. */ }
    }
    return pending;
  }
  enqueue(scope: UrlOpenScope, value: unknown, now = Date.now()): UrlOpenRequest {
    if (typeof value !== 'string' || value.length > 8192) throw new Error('A valid HTTP(S) URL is required');
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Only HTTP(S) URLs without embedded credentials are supported');
    const request: UrlOpenRequest = { kind: 'open_url', id: randomUUID(), url: url.href, expiresAt: now + 30_000 };
    this.add(scope, request, now);
    return request;
  }
  enqueueCommand(scope: UrlOpenScope, command: ManageThreadsCommand): Promise<Outcome> {
    const now = Date.now();
    const pending = this.add(scope, { ...command, id: randomUUID(), expiresAt: now + this.lifetime }, now);
    return new Promise(resolve => {
      pending.finish = resolve;
      pending.timer = setTimeout(() => this.finish(pending.request.id, { status: 'expired', claimed: pending.claimed }), this.lifetime);
    });
  }
  /** Legacy open_url consumers must never consume a mutation they cannot acknowledge. */
  claim(scope: UrlOpenScope, now = Date.now()): UrlOpenRequest | null {
    return this.take(scope, now, true) as UrlOpenRequest | null;
  }
  claimCommand(scope: UrlOpenScope, now = Date.now()): UiCommandRequest | null {
    return this.take(scope, now, false);
  }
  private take(scope: UrlOpenScope, now: number, urlsOnly: boolean): UiCommandRequest | null {
    this.prune(now);
    for (const [id, pending] of this.requests) {
      if (pending.scope !== key(scope) || pending.claimed || (urlsOnly && pending.request.kind !== 'open_url')) continue;
      pending.claimed = true;
      if (pending.request.kind === 'open_url') this.requests.delete(id);
      return pending.request;
    }
    return null;
  }
  acknowledge(scope: UrlOpenScope, id: string, result: UiCommandAck, now = Date.now()): boolean {
    this.prune(now);
    const pending = this.requests.get(id);
    if (!pending?.claimed || pending.scope !== key(scope)) return false;
    this.finish(id, result);
    return true;
  }
}
export const urlOpenRequests = new UrlOpenRequests();
