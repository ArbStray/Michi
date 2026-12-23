import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { SRC } from '../designScans.shared.js';

/**
 * Components that stay mounted for the life of the window must not capture
 * the nodes map in a closure. All closures of one render share a scope, so a
 * callback memoized in an old render keeps that render's map, with every
 * message then loaded, and letting go of old conversations
 * (conversationRetention) frees nothing. They read the map through a ref.
 */
const ALWAYS_MOUNTED = [
  'App.tsx',
  'state/chatStore.tsx',
  'components/terminal/WorkspaceTree.tsx',
  'components/terminal/ActivityView.tsx',
  'components/terminal/sidebar/useSidebarTreeController.ts',
];
const MAP_HOOKS = new Set(['useChatNodesSnapshot', 'useStructuralSnapshot']);

/** The local a declaration gives a nodes map: a map hook's result, or the state ChatProvider keeps it in. */
function mapName(node) {
  if (!ts.isVariableDeclaration(node) || !node.initializer || !ts.isCallExpression(node.initializer)) return undefined;
  const call = node.initializer;
  if (!ts.isIdentifier(call.expression)) return undefined;
  if (ts.isIdentifier(node.name)) return MAP_HOOKS.has(call.expression.text) ? node.name.text : undefined;
  if (call.expression.text !== 'useState' || call.typeArguments?.[0]?.getText() !== 'Record<string, ChatNodeState>') return undefined;
  const first = ts.isArrayBindingPattern(node.name) ? node.name.elements[0] : undefined;
  return first && ts.isBindingElement(first) && ts.isIdentifier(first.name) ? first.name.text : undefined;
}

/** A member, attribute or property called like the map, not the map itself. */
const isName = (node) => node.parent.name === node && !ts.isShorthandPropertyAssignment(node.parent);

/** Every use of a component's nodes map inside a function nested in it, as "line: code". */
function captures(source) {
  const file = ts.createSourceFile('file.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = [];
  const visit = (node, maps, owner, at) => {
    if (ts.isIdentifier(node) && maps.has(node.text) && at !== owner && !isName(node)) {
      found.push(`${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.parent.getText().replace(/\s+/g, ' ').slice(0, 80)}`);
    }
    if (ts.isFunctionLike(node)) {
      const own = new Set();
      const collect = (child) => {
        const name = mapName(child);
        if (name) own.add(name);
        if (!ts.isFunctionLike(child)) ts.forEachChild(child, collect);
      };
      if (node.body) ts.forEachChild(node.body, collect);
      const shadowed = new Set(node.parameters.flatMap((p) => (ts.isIdentifier(p.name) ? [p.name.text] : [])));
      const inherited = new Set([...maps].filter((name) => !shadowed.has(name)));
      ts.forEachChild(node, (child) => visit(child, own.size ? own : inherited, own.size ? node : owner, node));
      return;
    }
    ts.forEachChild(node, (child) => visit(child, maps, owner, at));
  };
  visit(file, new Set(), undefined, undefined);
  return found;
}

describe('the nodes map in components that stay mounted', () => {
  it.each(ALWAYS_MOUNTED)('is captured by no closure in %s', (path) => {
    expect(captures(readFileSync(join(SRC, path), 'utf8'))).toEqual([]);
  });

  it('is found where a closure captures it, and not where it is read through a ref', () => {
    const component = (body) => `function Tree() { const nodes = useChatNodesSnapshot(); const ref = useRef(nodes); ref.current = nodes; ${body} }`;
    expect(captures(component('return useCallback((id) => nodes[id], [nodes]);'))).toEqual(['1: nodes[id]']);
    expect(captures(component('return useMemo(() => ({ nodes }), [nodes]);'))).toHaveLength(1);
    expect(captures(component('return useCallback((id) => ref.current[id], [nodes]);'))).toEqual([]);
    expect(captures(component('return useCallback((nodes) => nodes.length, []);'))).toEqual([]);
    expect(captures('function P() { const [nodes, setNodes] = useState<Record<string, ChatNodeState>>({}); return () => nodes; }')).toHaveLength(1);
  });
});
