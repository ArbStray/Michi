import { HeldNodeWrites } from './heldNodeWrites';
import type { ChatNodeState } from './chatTypes';

type Nodes = Record<string, ChatNodeState>;

const node = (id: string, text = ''): ChatNodeState => ({ nodeId: id, title: text } as unknown as ChatNodeState);

function setup(nodes: Nodes) {
  const ref = { current: nodes };
  const applied: Array<{ previous: Nodes; next: Nodes; ids: readonly string[] }> = [];
  const writes = new HeldNodeWrites(ref, (previous, next, ids) => applied.push({ previous, next, ids }));
  return { ref, writes, applied };
}

describe('HeldNodeWrites', () => {
  it('shows a held write through node() without building a new map', () => {
    const base = { a: node('a'), b: node('b') };
    const { writes, applied } = setup(base);
    const a1 = node('a', 'one');
    writes.hold('a', a1);
    expect(writes.node('a')).toBe(a1);
    expect(writes.node('b')).toBe(base.b);
    expect(applied).toHaveLength(0);
  });

  it('puts every held write into one new map when the map is read, and tells which ids changed', () => {
    const base = { a: node('a'), b: node('b'), c: node('c') };
    const { ref, writes, applied } = setup(base);
    writes.hold('a', node('a', 'one'));
    writes.hold('a', node('a', 'two'));
    writes.hold('b', node('b', 'one'));

    const read = ref.current;
    expect(read).not.toBe(base);
    expect(read.a.title).toBe('two');
    expect(read.b.title).toBe('one');
    expect(read.c).toBe(base.c);
    expect(base.a.title).toBe('');
    expect(applied).toEqual([{ previous: base, next: read, ids: ['a', 'b'] }]);
    // Nothing more held: a second read is the same map and copies nothing.
    expect(ref.current).toBe(read);
    expect(applied).toHaveLength(1);
  });

  it('reads the map as it is while nothing is held', () => {
    const base = { a: node('a') };
    const { ref, applied } = setup(base);
    expect(ref.current).toBe(base);
    expect(applied).toHaveLength(0);
  });

  it('drops held writes when the whole map is replaced', () => {
    const { ref, writes, applied } = setup({ a: node('a') });
    writes.hold('a', node('a', 'held'));
    const replaced = { b: node('b') };
    ref.current = replaced;
    expect(writes.node('a')).toBeUndefined();
    expect(ref.current).toBe(replaced);
    expect(applied).toHaveLength(0);
  });

  it('a writer that read the map first keeps the held writes it read', () => {
    const { ref, writes } = setup({ a: node('a'), b: node('b') });
    writes.hold('a', node('a', 'held'));
    const { b: _b, ...rest } = ref.current;
    ref.current = rest;
    expect(ref.current.a.title).toBe('held');
    expect(ref.current.b).toBeUndefined();
  });
});
