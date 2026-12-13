// Shared by scripts/agent-rules-*.test.mjs: rules that AGENTS.md stated as
// sentences, checked against the repository. Source is parsed with the
// TypeScript AST, so comments and strings that name a pattern do not count.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ts = createRequire(import.meta.url)('typescript');
export const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.git', 'test-results', 'playwright-report']);

/** Repo-relative paths (forward slashes) of the files under `directory` whose name matches `pattern`. */
export function filesUnder(directory, pattern) {
  const walk = (path) => readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const child = join(path, entry.name);
    if (entry.isDirectory()) return SKIP_DIRS.has(entry.name) ? [] : walk(child);
    return pattern.test(entry.name) ? [relative(root, child).split(sep).join('/')] : [];
  });
  return walk(join(root, directory)).sort();
}

/** Product source: TypeScript under `<dir>` for each directory, tests and their helpers left out. */
export function productSources(directories) {
  return directories.flatMap((directory) => filesUnder(directory, /\.(?:[cm]?ts|tsx)$/))
    .filter((file) => !/\.(?:test|spec)\.[cm]?tsx?$|\.d\.ts$|\/(?:test|__tests__|__mocks__)\//.test(file));
}

export const read = (file) => readFileSync(join(root, file), 'utf8');

export function parse(file, text) {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /x$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}

export const lineOf = (source, node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;

/** One line of code for a finding's key: whitespace collapsed, long text cut. */
export function snippet(source, node, max = 120) {
  const text = node.getText(source).replace(/\s+/g, ' ');
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * Baseline keys for findings: `<file>\t<text>`, with ` #2`, ` #3` on repeats
 * in one file. Lines are left out, so moving code does not change a baseline.
 * @param {{ file: string, line: number, text: string }[]} findings
 */
export function keyed(findings) {
  const seen = new Map();
  return findings.map((finding) => {
    const base = `${finding.file}\t${finding.text}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { ...finding, key: count === 1 ? base : `${base} #${count}` };
  });
}

/** Findings missing from the baseline (`added`) and baseline entries that no longer occur (`stale`). */
export function compareBaseline(baseline, findings) {
  const allowed = new Set(baseline);
  const now = new Set(findings.map((finding) => finding.key));
  return {
    added: findings.filter((finding) => !allowed.has(finding.key)),
    stale: baseline.filter((key) => !now.has(key)),
  };
}

/**
 * Fails on findings outside the baseline and on baseline entries that no
 * longer occur: the baseline only shrinks.
 * @param {{ baselineFile: string, findings: ReturnType<typeof keyed>, fix: string }} options
 *   `fix` says what to write instead; it is the how-to AGENTS.md carried.
 */
export function assertRatchet({ baselineFile, findings, fix }) {
  const baseline = JSON.parse(read(baselineFile));
  const { added, stale } = compareBaseline(baseline, findings);
  const lines = [];
  if (added.length) {
    lines.push(`${added.length} new:`, ...added.map((f) => `  ${f.file}:${f.line}  ${f.text}`), fix,
      `Only when a site is unavoidable, add its line to ${baselineFile} and give the reason in the commit body:`,
      ...added.map((f) => `  ${JSON.stringify(f.key)}`));
  }
  if (stale.length) {
    lines.push(`${stale.length} entr${stale.length === 1 ? 'y' : 'ies'} of ${baselineFile} no longer occur${stale.length === 1 ? 's' : ''}.`
      + ' The baseline only shrinks: delete', ...stale.map((key) => `  ${JSON.stringify(key)}`));
  }
  if (lines.length) assert.fail(lines.join('\n'));
}
