/**
 * What a turn changed, kept for its Review (decided 2026-12-02, docs/design/ux-guidelines.md §4): the
 * file changes its runtime reported (runtime events file_change and turn_diff) become one record per
 * assistant message in data.db (repository/turnChanges.ts). The record does not depend on the files
 * still being where the agent wrote them, so a turn that worked in a worktree since removed, or whose
 * changes were committed or edited again, still shows what it did. The diff is kept
 * TURN_CHANGES_KEPT_DAYS; a turn whose diff is over TURN_CHANGES_MAX_BYTES keeps only its file list.
 *
 * Changes a runtime does not report (a shell command's, a runtime with no such events) are not in it;
 * the turn's Review then falls back to the live working tree (service.ts).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ReviewFile } from 'michi-shared';
import type { GitRunner } from 'michi-review';
import { parseDiffFiles } from 'michi-review/diff';
import { log } from '../logger';
import { saveTurnChanges, type TurnChangesRecord } from '../repository/turnChanges';
import type { FileSides, TurnChangeCollector } from '../turnChangeCollector';
import { reviewGit } from './host';

export const TURN_CHANGES_KEPT_DAYS = 30;
export const TURN_CHANGES_MAX_BYTES = 1024 * 1024;
/** Whole-file context, as review/src/diffLines.ts FULL_CONTEXT asks of git. */
const FULL_CONTEXT = 999_999;

/** The repository a path sits in: the nearest directory up with a `.git` entry (a linked worktree has a file). */
function repositoryRoot(absolutePath: string): string | null {
  let dir = path.dirname(absolutePath);
  for (;;) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/**
 * How the Review names each file: its path in its repository, prefixed with the repository's folder
 * name when the turn touched more than one. A path outside any repository, or a relative one, stays as given.
 */
export function displayPaths(paths: readonly string[]): Map<string, string> {
  const roots = new Map<string, string | null>();
  for (const p of paths) roots.set(p, path.isAbsolute(p) ? repositoryRoot(p) : null);
  const distinct = new Set([...roots.values()].filter((root): root is string => root !== null));
  const names = new Map<string, string>();
  for (const p of paths) {
    const root = roots.get(p);
    if (!root) { names.set(p, p); continue; }
    const inRepo = path.relative(root, p).split(path.sep).join('/');
    names.set(p, distinct.size > 1 ? `${path.basename(root)}/${inRepo}` : inRepo);
  }
  return names;
}

function header(name: string, sides: FileSides): string[] {
  const lines = [`diff --git a/${name} b/${name}`];
  if (sides.before === null) lines.push('new file mode 100644');
  if (sides.after === null) lines.push('deleted file mode 100644');
  return lines;
}

/**
 * One file's unified diff with whole-file context; null when both sides are the same, `too_large` when
 * the file alone is past the cap.
 */
async function fileDiff(git: GitRunner, scratch: string, index: number, name: string, sides: { before: string | null; after: string | null }): Promise<string | null | 'too_large'> {
  if (sides.before === sides.after) return null;
  if ((sides.before?.length ?? 0) + (sides.after?.length ?? 0) > TURN_CHANGES_MAX_BYTES * 4) return 'too_large';
  const side = (content: string | null, label: string): string => {
    if (content === null) return '/dev/null';
    const file = path.join(scratch, `${index}.${label}`);
    fs.writeFileSync(file, content, { mode: 0o600 });
    return file;
  };
  const oldFile = side(sides.before, 'old');
  const newFile = side(sides.after, 'new');
  const result = await git(scratch, ['diff', '--no-index', '--no-color', '--no-ext-diff', '--no-textconv', `-U${FULL_CONTEXT}`, '--', oldFile, newFile],
    { maxBytes: TURN_CHANGES_MAX_BYTES * 2 });
  // --no-index exits 1 when the files differ.
  if (result.code !== 0 && result.code !== 1) throw new Error(`git diff --no-index exited ${result.code}`);
  if (result.capped) return 'too_large';
  const body = result.stdout.split('\n');
  const firstHunk = body.findIndex((line) => line.startsWith('@@') || line.startsWith('Binary files'));
  if (firstHunk < 0) return null;
  const rest = body.slice(firstHunk);
  if (rest[0].startsWith('Binary files')) return `${header(name, sides).join('\n')}\nBinary files a/${name} and b/${name} differ\n`;
  return [
    ...header(name, sides),
    `--- ${sides.before === null ? '/dev/null' : `a/${name}`}`,
    `+++ ${sides.after === null ? '/dev/null' : `b/${name}`}`,
    ...rest,
  ].join('\n').replace(/\n*$/, '\n');
}

export interface BuiltTurnChanges {
  files: ReviewFile[];
  patch: string | null;
  state: 'kept' | 'too_large';
  source: TurnChangesRecord['source'];
}

/** The record a collector's events make, or null when they changed nothing. */
export async function buildTurnChanges(collector: TurnChangeCollector, git: GitRunner = reviewGit): Promise<BuiltTurnChanges | null> {
  const { turnDiff, files } = collector.entries();
  let patch: string;
  let source: TurnChangesRecord['source'];
  const unknown = new Set<string>();
  let oversized = false;
  if (turnDiff !== null) {
    patch = turnDiff;
    source = 'turn_diff';
  } else {
    source = 'file_change';
    const names = displayPaths([...files.keys()]);
    const parts: string[] = [];
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-turn-changes-'));
    try {
      let index = 0;
      for (const [file, sides] of files) {
        const name = names.get(file) ?? file;
        index += 1;
        if (sides.before === undefined || sides.after === undefined) {
          // Known to be touched, not how: listed with no lines.
          unknown.add(name);
          parts.push(`${header(name, sides).join('\n')}\n`);
          continue;
        }
        const diff = await fileDiff(git, scratch, index, name, { before: sides.before, after: sides.after });
        if (diff === 'too_large') {
          oversized = true;
          unknown.add(name);
          parts.push(`${header(name, sides).join('\n')}\n`);
        } else if (diff !== null) {
          parts.push(diff);
        }
      }
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
    patch = parts.join('');
  }
  const parsed = parseDiffFiles(patch).map(({ file }) => (unknown.has(file.path) ? { ...file, countsUnknown: true as const } : file));
  if (parsed.length === 0) return null;
  const tooLarge = oversized || Buffer.byteLength(patch, 'utf8') > TURN_CHANGES_MAX_BYTES;
  return { files: parsed, patch: tooLarge ? null : patch, state: tooLarge ? 'too_large' : 'kept', source };
}

/** ChatHub.onTurnFinalized's listener (server.ts): a saved turn's reported changes become its record. */
export function recordFinalizedTurnChanges(turn: { persisted: boolean; nodeId: string; assistantMessageId: string; changes?: TurnChangeCollector }): Promise<void> {
  if (!turn.persisted || !turn.changes) return Promise.resolve();
  return recordTurnChanges({ nodeId: turn.nodeId, messageId: turn.assistantMessageId, collector: turn.changes });
}

/** Builds and stores a finished turn's record; a failure is logged and the turn keeps no record. */
export async function recordTurnChanges(input: {
  nodeId: string;
  messageId: string;
  collector: TurnChangeCollector;
  now?: number;
  git?: GitRunner;
}): Promise<void> {
  if (input.collector.empty) return;
  try {
    const built = await buildTurnChanges(input.collector, input.git);
    if (!built) return;
    saveTurnChanges({ messageId: input.messageId, nodeId: input.nodeId, createdAt: input.now ?? Date.now(), ...built });
  } catch (error) {
    log.warn('chat', 'turn changes were not recorded', {
      nodeId: input.nodeId,
      messageId: input.messageId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
