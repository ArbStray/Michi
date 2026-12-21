import type { ChatNodeState } from './chatTypes';

type Nodes = Record<string, ChatNodeState>;

/**
 * Streamed writes to the store's nodes map (ChatProvider's `nodesRef`), held
 * per node. A streamed action (HIGH_FREQ_ACTIONS) changes one node, and
 * writing it as `{ ...nodes, [id]: node }` copies the node of every thread of
 * every workspace. Past V8's 1,020 fast properties that copy walks a
 * dictionary: 0.9 ms at 3,300 nodes on a desktop CPU, twice per streamed
 * event, so a few replies streaming at once kept a phone's main thread busy.
 *
 * `node()` reads a held write at once. Reading the ref's `current` puts every
 * held write into the map, in one copy, before it returns: whatever reads the
 * whole map sees what a write per action would have shown it. Writing
 * `current` replaces the held writes too: its writer read them into the new
 * map, or meant to drop them, as a write per action would have been dropped.
 */
export class HeldNodeWrites {
  private map: Nodes;
  private readonly held = new Map<string, ChatNodeState>();

  /**
   * Takes over `ref.current`, so the ref's readers and writers need no change.
   * `onApply`: the held writes `ids` took the map from `previous` to `next`
   * (the change trackers' note).
   */
  constructor(
    ref: { current: Nodes },
    private readonly onApply: (previous: Nodes, next: Nodes, ids: readonly string[]) => void,
  ) {
    this.map = ref.current;
    Object.defineProperty(ref, 'current', {
      configurable: true,
      enumerable: true,
      get: () => this.read(),
      set: (nodes: Nodes) => {
        this.held.clear();
        this.map = nodes;
      },
    });
  }

  /** One node as the latest write left it, held or not, without building the map. */
  node(nodeId: string): ChatNodeState | undefined {
    return this.held.get(nodeId) ?? this.map[nodeId];
  }

  /**
   * The map as it was last read, without the writes held since: what the
   * last render showed whole-map readers. Reading it builds nothing.
   */
  settled(): Nodes {
    return this.map;
  }

  /** Hold a node's new state until the map is next read. */
  hold(nodeId: string, node: ChatNodeState): void {
    this.held.set(nodeId, node);
  }

  private read(): Nodes {
    if (this.held.size === 0) return this.map;
    const previous = this.map;
    const next: Nodes = { ...previous };
    for (const [id, node] of this.held) next[id] = node;
    const ids = [...this.held.keys()];
    this.held.clear();
    this.map = next;
    this.onApply(previous, next, ids);
    return next;
  }
}
