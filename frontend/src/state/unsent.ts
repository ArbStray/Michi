import { createContext, useCallback, useContext, useState, useSyncExternalStore, type SetStateAction } from 'react';

/**
 * What a conversation holds unsent beside its composer draft (the draft is
 * saved with its node): picks and text in a card not sent yet, and attached
 * files. Kept in this window's memory only, so leaving the conversation and
 * coming back finds them.
 */
export class UnsentStore {
  private readonly held = new Map<string, unknown>();
  private readonly listeners = new Set<() => void>();
  get(id: string): unknown { return this.held.get(id); }
  set(id: string, value: unknown): void {
    if (value === undefined ? !this.held.delete(id) : this.held.get(id) === value) return;
    if (value !== undefined) this.held.set(id, value);
    for (const notify of this.listeners) notify();
  }
  subscribe = (notify: () => void): (() => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };
}

/** The window's store, from ChatProvider. Outside one, a component keeps its own. */
export const UnsentContext = createContext<UnsentStore | null>(null);

/**
 * State kept under one conversation and `key` (what it belongs to there: a
 * request, a message's form) instead of the component. Without a conversation
 * it is plain component state. Setting undefined forgets it.
 */
export function useUnsent<T>(nodeId: string | undefined, key: string, initial: () => T) {
  const shared = useContext(UnsentContext);
  const [own] = useState(() => new UnsentStore());
  const [blank] = useState(initial);
  const store = nodeId && shared ? shared : own;
  const id = JSON.stringify([nodeId, key]);
  const value = (useSyncExternalStore(store.subscribe, () => store.get(id)) as T | undefined) ?? blank;
  const set = useCallback((next: SetStateAction<T> | undefined) => {
    const was = (store.get(id) as T | undefined) ?? blank;
    store.set(id, typeof next === 'function' ? (next as (was: T) => T)(was) : next);
  }, [store, id, blank]);
  return [value, set] as const;
}
