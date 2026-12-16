/**
 * The reference a caller holds for an entity on another machine:
 * `remote:<connectionId>:<serverId>`, where the connection is the caller's
 * saved connection to that machine and the last part is the entity's own id
 * there. The renderer (frontend/src/config/backendIdentity.ts) and the
 * backend's cross-machine tools (backend/src/services/crossMachine) share it:
 * a reference one hands out, the other routes back to the same target.
 * Losing the prefix can never turn a remote id into this machine's.
 */
const PREFIX = 'remote:';

export const LOCAL_BACKEND_CONNECTION_ID = 'local';

/** A missing connection id means this machine's backend. */
export function isLocalConnectionId(connectionId?: string | null): boolean {
  return !connectionId || connectionId === LOCAL_BACKEND_CONNECTION_ID;
}

/** The connection and the target's own id of a `remote:` reference; null for this machine's id. Throws when malformed. */
export function remoteEntityIdentity(id: string): { connectionId: string; id: string } | null {
  if (!id.startsWith(PREFIX)) return null;
  const separator = id.indexOf(':', PREFIX.length);
  if (separator < 0) throw new Error('Malformed remote entity identity');
  const connectionId = decodeURIComponent(id.slice(PREFIX.length, separator));
  const serverId = decodeURIComponent(id.slice(separator + 1));
  if (isLocalConnectionId(connectionId) || !serverId) throw new Error('Malformed remote entity identity');
  return { connectionId, id: serverId };
}

/** The connection an id belongs to: its `remote:` prefix's, else this machine's. */
export function entityConnectionId(id: string): string {
  return remoteEntityIdentity(id)?.connectionId ?? LOCAL_BACKEND_CONNECTION_ID;
}

/** Fail-closed: any `remote:` id, a malformed one included, is not this machine's. */
export function namesRemoteEntity(id: string): boolean {
  return id.startsWith(PREFIX);
}

/** `id` as the holder of `connectionId` names it. Throws for an id of another connection. */
export function backendEntityId(connectionId: string, id: string): string {
  if (!id || connectionId === LOCAL_BACKEND_CONNECTION_ID) return id;
  const existing = remoteEntityIdentity(id);
  if (existing) {
    if (existing.connectionId !== connectionId) throw new Error('Entity belongs to a different backend connection');
    return id;
  }
  return `${PREFIX}${encodeURIComponent(connectionId)}:${encodeURIComponent(id)}`;
}

/** The target's own id of a reference (this machine's id as is). Throws for one of another connection. */
export function serverEntityId(id: string, connectionId?: string): string {
  const identity = remoteEntityIdentity(id);
  if (!identity) return id;
  if (connectionId !== undefined && identity.connectionId !== connectionId) {
    throw new Error('Entity belongs to a different backend connection');
  }
  return identity.id;
}
