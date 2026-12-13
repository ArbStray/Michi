import assert from 'node:assert/strict';
import test from 'node:test';
import { lineOf, parse, productSources, read, snippet, ts } from './lib/agent-rules.mjs';

// A michi://node or michi://page link is built by shared/src/michiLinks.ts and
// nowhere else: one place encodes the id and cleans a Markdown label, and
// frontend/src/state/assistant/assistantLinks.ts parses what it builds.
// Prose that shows the form (`[title](michi://node/<nodeId>)` in a prompt or a
// tool description) is not a builder and stays allowed.

const HELPER = 'shared/src/michiLinks.ts';
const FIX = `Build these links with michiNodeLink, michiNodeMarkdownLink or michiPageLink from ${HELPER} (exported by michi-shared).`;
const SOURCE_DIRS = ['backend/src', 'frontend/src', 'runtime/src', 'shared/src', 'review/src'];
const PREFIX = /michi:\/\/(?:node|page)\/$/i;

/** Places that splice a value right after `michi://node/` or `michi://page/`: a template substitution or a `+`. */
function handBuiltLinks(file, text) {
  if (!/michi:\/\//i.test(text)) return [];
  const source = parse(file, text);
  const found = [];
  const report = (node) => found.push({ file, line: lineOf(source, node), text: snippet(source, node) });
  const visit = (node) => {
    if (ts.isTemplateExpression(node)) {
      const before = [node.head.text, ...node.templateSpans.slice(0, -1).map((span) => span.literal.text)];
      if (before.some((literal) => PREFIX.test(literal))) report(node);
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken
      && ts.isStringLiteralLike(node.left) && PREFIX.test(node.left.text)) {
      report(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test('michi:// links in product code are built by shared/src/michiLinks.ts', () => {
  const findings = productSources(SOURCE_DIRS).filter((file) => file !== HELPER)
    .flatMap((file) => handBuiltLinks(file, read(file)));
  assert.deepEqual(findings, [], `${FIX}\n${findings.map((f) => `  ${f.file}:${f.line}  ${f.text}`).join('\n')}`);
});

test('the scan finds spliced links and leaves prose and parsers alone', () => {
  const built = [
    'const a = `michi://node/${id}`;',
    'const b = `[${title}](michi://node/${id})`;',
    'const c = `${id} in michi://page/${pageId}`;',
    'const d = `michi://page/${encodeURIComponent(p)}?block=${b}`;',
    "const e = 'michi://node/' + id;",
    'const f = `- ${title} · MICHI://Node/${id}`;',
  ];
  assert.deepEqual(handBuiltLinks('built.ts', built.join('\n')).map((f) => f.line), [1, 2, 3, 4, 5, 6]);

  const allowed = [
    "const rule = 'Link a conversation as [title](michi://node/<nodeId>).';",
    'const note = `cite one as [title](michi://node/<nodeId>?message=${"<id>"})`;',
    'const NODE_RE = /^michi:\\/\\/node\\/([^/?#\\s]+)$/i;',
    '// returns `michi://node/${nodeId}`',
    'const link = michiNodeLink(id);',
    'const other = `https://example.com/node/${id}`;',
  ];
  assert.deepEqual(handBuiltLinks('allowed.ts', allowed.join('\n')), []);
});
