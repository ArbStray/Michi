import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// What designScans.css.test.js and designScans.tsx.test.js share: the file
// walk, a CSS reader that keeps line numbers (the rule walk of
// hoverGate.css.test.js, with each rule's body and offset), a .ts/.tsx reader,
// the baseline that only shrinks, and the failure text. A .js file, as the
// tests that read files are: src/ is typechecked without Node's types.

export const SRC = dirname(fileURLToPath(import.meta.url));
const BASELINE = join(SRC, 'designScans.baseline.json');

/** Paths under src/ whose name passes `keep`; vendored blocks keep their upstream styles, src/test/ holds fixtures. */
export function sourceFiles(keep, dir = SRC) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' || entry.name === 'vendor-blocks' || (entry.name === 'test' && dir === SRC) ? [] : sourceFiles(keep, path);
    }
    return keep(entry.name) ? [path] : [];
  });
}

export const nameOf = (path) => relative(SRC, path).split(sep).join('/');

/** The file's text, or null when it went away while the tree was read (another change in progress). */
export function readSource(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
}

/** The same text with every character but a line break turned into a space, so offsets and lines hold. */
const blank = (text) => text.replace(/[^\n]/g, ' ');

/** 1-based line of an offset, through a table of line starts. */
function lineTable(text) {
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return (offset) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid] <= offset) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
}

/** One finding, shown as `line  text` in a failure. */
export function hit(line, shown) {
  const text = String(shown).trim().replace(/\s+/g, ' ');
  return { line, text: text.length > 110 ? `${text.slice(0, 107)}…` : text };
}

/** A selector list split at its top-level commas, whitespace collapsed (hoverGate.css.test.js). */
export function selectorsOf(head) {
  const selectors = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < head.length; i++) {
    if (head[i] === '(') depth++;
    else if (head[i] === ')') depth--;
    else if (head[i] === ',' && depth === 0) {
      selectors.push(head.slice(start, i));
      start = i + 1;
    }
  }
  return [...selectors, head.slice(start)].map((selector) => selector.trim().replace(/\s+/g, ' '));
}

/** Whether a selector matches in a state: the pattern outside any :not() (hoverGate.css.test.js). */
export function inState(selector, state) {
  let flat = selector;
  for (let before; before !== flat;) {
    before = flat;
    flat = flat.replace(/(:not)?\(([^()]*)\)/g, (_, not, inner) => (not ? '' : `[${inner}]`));
  }
  return state.test(flat);
}

/** A selector without what its :has() and :not() hold, so a state in it is the element's own; other brackets flatten to […]. */
export function ownState(selector) {
  let flat = selector;
  for (let before; before !== flat;) {
    before = flat;
    flat = flat.replace(/(:has|:not)?\(([^()]*)\)/g, (_, dropped, inner) => (dropped ? '' : `[${inner}]`));
  }
  return flat;
}

/** Whether the at-rule conditions around a rule gate it to a real pointer (hoverGate.css.test.js). */
export const hoverGated = (conditions) => conditions.some((condition) => /^@media\b/.test(condition) && /(?:^|[^-\w])hover:\s*hover\b/.test(condition));

/** `prop: value` declarations of a block, split at its top-level semicolons; nested blocks are not read. */
function declarationsOf(body, bodyAt) {
  const declarations = [];
  let depth = 0;
  let start = 0;
  const push = (end) => {
    const chunk = body.slice(start, end);
    const colon = chunk.indexOf(':');
    if (colon > 0 && !chunk.includes('{') && !chunk.includes('}')) {
      declarations.push({
        prop: chunk.slice(0, colon).trim().toLowerCase(),
        value: chunk.slice(colon + 1).trim().replace(/\s+/g, ' '),
        at: bodyAt + start + Math.max(0, chunk.search(/\S/)),
      });
    }
    start = end + 1;
  };
  for (let i = 0; i < body.length; i++) {
    const char = body[i];
    if (char === '(' || char === '{') depth++;
    else if (char === ')') depth--;
    else if (char === '}') {
      depth--;
      if (depth === 0) start = i + 1;
    } else if (char === ';' && depth === 0) push(i);
  }
  push(body.length);
  return declarations;
}

/**
 * Style rules with the at-rule conditions around them, and @keyframes blocks,
 * each with its offset in the file. The walk is hoverGate.css.test.js's.
 */
function blocksOf(css, base = 0, conditions = [], out = { rules: [], keyframes: [] }) {
  for (let at = 0; at < css.length;) {
    const open = css.indexOf('{', at);
    if (open < 0) break;
    let depth = 1;
    let end = open + 1;
    for (; end < css.length && depth; end++) depth += css[end] === '{' ? 1 : css[end] === '}' ? -1 : 0;
    const rawHead = css.slice(at, open);
    const head = rawHead.trim().replace(/\s+/g, ' ');
    const headAt = base + at + Math.max(0, rawHead.search(/\S/));
    const body = css.slice(open + 1, end - 1);
    const bodyAt = base + open + 1;
    if (/^@(media|supports|layer|container)/.test(head)) blocksOf(body, bodyAt, [...conditions, head], out);
    else if (/^@(-webkit-)?keyframes\b/.test(head)) out.keyframes.push({ name: head.split(' ')[1] ?? '', body, at: headAt });
    else if (!head.startsWith('@')) out.rules.push({ head, selectors: selectorsOf(head), body, conditions, at: headAt, declarations: declarationsOf(body, bodyAt) });
    at = end;
  }
  return out;
}

/** A CSS text as the scans read it: comments blanked, rules, keyframes, and a line for every offset. */
export function cssSource(name, raw) {
  const text = raw.replace(/\/\*[\s\S]*?\*\//g, blank);
  const lineOf = lineTable(text);
  const lines = text.split('\n');
  return { name, text, lineOf, ...blocksOf(text), hit: (at, shown) => hit(lineOf(at), shown ?? lines[lineOf(at) - 1]) };
}

/**
 * A .ts/.tsx file as the scans read it, parsed once: `code` is the text with
 * comments blanked (strings, templates, JSX text and regular expressions are
 * kept, so a `//` inside one is not a comment), `elements` its JSX opening
 * tags with their attributes, `props` its object properties, `strings` its
 * string literals and template chunks, `templates` whole template literals
 * with each `${…}` turned into as many x. `ts` is the typescript module.
 */
export function tsSource(ts, name, raw) {
  const file = ts.createSourceFile(name, raw, ts.ScriptTarget.Latest, false, name.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const lineOf = lineTable(raw);
  const literals = [];
  const elements = [];
  const props = [];
  const strings = [];
  const templates = [];
  const slice = (node) => raw.slice(node.getStart(file), node.end);
  const visit = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const start = node.getStart(file);
      literals.push([start, node.end]);
      strings.push({ text: node.text, at: start });
      if (ts.isNoSubstitutionTemplateLiteral(node)) templates.push({ text: raw.slice(start + 1, node.end - 1), at: start + 1 });
    } else if (ts.isTemplateExpression(node)) {
      const start = node.getStart(file);
      let text = '';
      let from = start + 1;
      let before = node.head;
      literals.push([start, node.head.end]);
      strings.push({ text: node.head.text, at: start });
      for (const span of node.templateSpans) {
        const close = span.literal.getStart(file) + 1;
        text += raw.slice(from, before.end - 2) + 'x'.repeat(close - (before.end - 2));
        from = close;
        before = span.literal;
        literals.push([close - 1, span.literal.end]);
        strings.push({ text: span.literal.text, at: close - 1 });
      }
      templates.push({ text: text + raw.slice(from, node.end - 1), at: start + 1 });
    } else if (ts.isJsxText(node) || node.kind === ts.SyntaxKind.RegularExpressionLiteral) {
      literals.push([node.getStart(file), node.end]);
    } else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const attrs = new Map();
      let spread = false;
      for (const attr of node.attributes.properties) {
        if (ts.isJsxAttribute(attr)) attrs.set(slice(attr.name), attr.initializer ? slice(attr.initializer) : true);
        else spread = true;
      }
      elements.push({ tag: slice(node.tagName), attrs, spread, at: node.getStart(file), end: node.end, text: slice(node) });
    } else if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))) {
      const value = node.initializer;
      props.push({
        name: node.name.text,
        value: slice(value),
        literal: ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value) ? value.text : ts.isNumericLiteral(value) ? Number(value.text.replace(/_/g, '')) : undefined,
        at: node.getStart(file),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  literals.sort((a, b) => a[0] - b[0]);
  let code = '';
  let done = 0;
  let next = 0;
  for (let i = 0; i < raw.length; i++) {
    while (next < literals.length && literals[next][1] <= i) next++;
    if (next < literals.length && literals[next][0] <= i) {
      i = literals[next][1] - 1;
      continue;
    }
    if (raw[i] !== '/' || (raw[i + 1] !== '/' && raw[i + 1] !== '*')) continue;
    const line = raw[i + 1] === '/';
    const close = line ? raw.indexOf('\n', i) : raw.indexOf('*/', i + 2);
    const end = close < 0 ? raw.length : line ? close : close + 2;
    code += raw.slice(done, i) + blank(raw.slice(i, end));
    done = end;
    i = end - 1;
  }
  code += raw.slice(done);
  const lines = code.split('\n');
  return { name, text: raw, code, lineOf, elements, props, strings, templates, hit: (at, shown) => hit(lineOf(at), shown ?? lines[lineOf(at) - 1]) };
}

/** Findings of a pattern over a source's text (comments already blanked), one per match that `keep` lets through. `pattern` needs the g flag. */
export function textHits(source, pattern, keep = () => true) {
  const text = source.code ?? source.text;
  const found = [];
  pattern.lastIndex = 0;
  for (let match; (match = pattern.exec(text));) {
    if (keep(match)) found.push(source.hit(match.index, text.slice(match.index, match.index + 90).split('\n')[0]));
    if (match[0] === '') pattern.lastIndex++;
  }
  return found;
}

/** Findings among a CSS file's declarations: `test(declaration, rule)` picks them, each shown as `prop: value`. */
export function declarationHits(source, test) {
  return source.rules.flatMap((rule) => rule.declarations
    .filter((declaration) => test(declaration, rule))
    .map((declaration) => source.hit(declaration.at, `${declaration.prop}: ${declaration.value}`)));
}

/** A read of the fully round radius (index.css :root). */
export const ROUND_RADIUS = /var\(\s*--ui-radius-pill\s*\)/;
const ROUND_BAR_PX = 8;
// Round shapes whose size is not in the rule that rounds them: count badges
// that grow with their number, and the ring a landing branch draws on the
// phone's pane icon.
const ROUND_BY_NAME = new Set(['.companion-tab__count', '.companion-fold__count', '.michi-doc-topic__open', '.mobile-pane-icon']);
const pxOf = (value) => (/^[\d.]+(?:px)?$/.test(value ?? '') ? parseFloat(value) : NaN);

/**
 * Whether sizes make a round shape: a circle (equal width and height), a
 * count badge (min-width equal to height) or a bar or thumb at most 8px
 * thick, which --ui-radius rounds the same. Values are compared as written.
 */
export function roundSizes({ width, height, minWidth }) {
  if (width && width === height) return true;
  if (minWidth && minWidth === height) return true;
  return pxOf(width) <= ROUND_BAR_PX || pxOf(height) <= ROUND_BAR_PX;
}

/** Style rules that take the fully round radius without being a round shape (tokens.md TK-20), each as a finding. */
export function roundRadiusHits(source, hitAt = (at, shown) => source.hit(at, shown)) {
  return source.rules.flatMap(({ selectors, declarations }) => {
    const radius = declarations.find(({ prop, value }) => /^border(?:-\w+-\w+)?-radius$/.test(prop) && ROUND_RADIUS.test(value));
    if (!radius) return [];
    const value = (prop) => declarations.findLast((declaration) => declaration.prop === prop)?.value;
    const round = roundSizes({ width: value('width'), height: value('height'), minWidth: value('min-width') })
      || selectors.every((selector) => /::-webkit-scrollbar-thumb$/.test(selector) || ROUND_BY_NAME.has(selector));
    return round ? [] : [hitAt(radius.at, `${selectors.join(', ')} { ${radius.prop}: ${radius.value} }`)];
  });
}

/** The curves motion/tokens.ts names (EASE, KEYBOARD_MOVE), each as `a,b,c,d` in plain numbers. */
export function tokenCurves() {
  const tokens = readFileSync(join(SRC, 'motion/tokens.ts'), 'utf8');
  return new Set([...tokens.matchAll(/\[\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\]/g)].map((match) => match.slice(1).map(Number).join(',')));
}

/** Each cubic-bezier() a text types out in numbers, as `a,b,c,d`. */
export const typedCurves = (text) => [...text.matchAll(/cubic-bezier\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)/g)].map((match) => match.slice(1).map(Number).join(','));

/** A literal fallback on a palette, type, motion or font token (tokens.md TK-01); the shell's layout hooks keep theirs. */
export const TOKEN_LITERAL_FALLBACK = /var\(\s*--(?!term-(?:pane|sidebar|dashboard|shell|content|chrome|composer-radius|message-radius|topbar-zone-bg)\b)(?:term|ui|fs|ls|t|z|sel-bar|scrim|focus|font|color)-[\w-]+\s*,(?!\s*var\()/g;

/** A read of a legacy alias or of an @theme name (tokens.md TK-02). */
export const LEGACY_ALIAS = /var\(\s*--(?:fg|fg-muted|fg-subtle|surface|surface-muted|surface-hover|surface-alt|line|line-strong|accent|accent-fg|accent-soft|danger|ok|app-bg|app-bg-muted)(?![\w-])|var\(\s*--color-/g;

/** The baseline of one test file: `{ scan key: { file: count } }`. */
export function readBaseline(section) {
  return JSON.parse(readFileSync(BASELINE, 'utf8'))[section] ?? {};
}

/** Findings of one scan over the sources, by file name. `context` is what a scan needs beyond its own file. */
export function findingsOf(scan, sources, context) {
  const byFile = {};
  for (const source of sources) {
    const found = scan.find(source, context);
    if (found.length) byFile[source.name] = found;
  }
  return byFile;
}

/**
 * Where a scan's findings and its baseline disagree, as the text of the
 * failure ('' when they agree). A file above its count gained a violation: the
 * text names each place and the fix. A file below it, or one that is gone, has
 * an entry to lower or drop, so nobody can add violations back up to a stale
 * allowance: each list only shrinks.
 */
export function ratchetReport(scan, foundByFile, allowance = {}) {
  const over = [];
  const under = [];
  for (const name of [...new Set([...Object.keys(foundByFile), ...Object.keys(allowance)])].sort()) {
    const found = foundByFile[name] ?? [];
    const allowed = allowance[name] ?? 0;
    if (found.length > allowed) {
      const shown = found.slice(0, 8).map(({ line, text }) => `    ${name}:${line}  ${text}`);
      if (found.length > shown.length) shown.push(`    … and ${found.length - shown.length} more in ${name}`);
      if (allowed) over.push(`  ${name} has ${found.length}, its baseline allows ${allowed}; one of these is new:`);
      over.push(...shown);
    } else if (found.length < allowed) {
      under.push(`  ${name} has ${found.length}, its baseline says ${allowed}: ${found.length ? `lower the entry to ${found.length}` : 'delete the entry'}.`);
    }
  }
  const text = [];
  if (over.length) text.push(`${scan.id}: ${scan.rule}`, ...over, `  Fix: ${scan.fix}`);
  if (under.length) text.push(`${scan.id}: fewer violations than designScans.baseline.json lists under "${scan.key}" (the list only shrinks):`, ...under);
  return text.join('\n');
}

/** The smallest text the interface sets, in CSS px (owner 2026-12-13): below it, small text stops being readable. */
export const MIN_FONT_PX = 12;

/**
 * The px lengths under MIN_FONT_PX a value types out as a text size. Zero
 * (`font-size: 0` hides text) and an operand of a calc() or of a font
 * shorthand's line-height (`- 1px`, `13px/10px`) are not sizes.
 */
export function smallFontSizes(value) {
  const found = [];
  for (const match of String(value).matchAll(/(?<![\w.#-])(\d*\.?\d+)px\b/g)) {
    const px = Number(match[1]);
    if (px > 0 && px < MIN_FONT_PX && !/[-+*/]\s*$/.test(value.slice(0, match.index))) found.push(match[0]);
  }
  return found;
}

/**
 * Whether a size shrinks its text from another size (`0.88em`, `85%`,
 * `* 0.9`) with no floor at the minimum: `max(12px, 0.88em)` has one.
 */
export function shrinksBelowFloor(value) {
  if (!/(?<![\w.-])0?\.\d+em\b|(?<![\w.])\d{1,2}(?:\.\d+)?%|\*\s*0?\.\d+(?![\w.])/.test(value)) return false;
  const floor = /\b(?:max|clamp)\(\s*([\d.]+)px\s*,/.exec(value);
  return !(floor && Number(floor[1]) >= MIN_FONT_PX);
}

/**
 * The custom properties that carry a text size: every `--fs-*`, and each name
 * a `font-size` or `font` declaration, an inline `fontSize`, or another such
 * property reads through var(). `stylesheets` are cssSource() results,
 * `scripts` the text of .ts/.tsx files.
 */
export function fontSizeProperties(stylesheets, scripts = []) {
  const names = new Set();
  const read = (value) => {
    let grew = false;
    for (const [, name] of value.matchAll(/var\(\s*(--[\w-]+)/g)) {
      if (!names.has(name)) {
        names.add(name);
        grew = true;
      }
    }
    return grew;
  };
  // The value an inline `fontSize` is given, up to the comma or brace that ends it.
  for (const script of scripts) for (const [, value] of script.matchAll(/\bfontSize\s*[:=]\s*((?:[^,\n(){}]|\((?:[^()]|\([^()]*\))*\))*)/g)) read(value);
  const declarations = stylesheets.flatMap(({ rules }) => rules.flatMap((rule) => rule.declarations));
  for (let grew = true; grew;) {
    grew = false;
    for (const { prop, value } of declarations) {
      if ((prop === 'font-size' || prop === 'font' || names.has(prop)) && read(value)) grew = true;
    }
  }
  return names;
}

/** Whether a CSS property sets a text size: `font-size`, the `font` shorthand, a `--fs-*` step, or a property fontSizeProperties() found. */
export const setsFontSize = (prop, sizeProps) => prop === 'font-size' || prop === 'font' || prop.startsWith('--fs-') || sizeProps.has(prop);
