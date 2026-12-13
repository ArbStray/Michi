/**
 * A turn's record of what it changed (services/review/turnChanges.ts, repository/turnChanges.ts): built
 * from the runtime's file changes or its own turn diff, stored per assistant message, cleared by the
 * retention sweep after 30 days, deleted with its message, and read by the turn's Review in place of
 * the live working tree, so a worktree removed since still shows what the turn did.
 */

import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { userTurnAssistantId } from 'michi-shared';
import { closeDb, getDb, initDb } from '../src/services/db';
import { getTurnChanges, pruneTurnChanges, saveTurnChanges } from '../src/services/repository/turnChanges';
import { createReviewService } from '../src/services/review/service';
import { buildTurnChanges, displayPaths, recordTurnChanges, TURN_CHANGES_KEPT_DAYS, TURN_CHANGES_MAX_BYTES } from '../src/services/review/turnChanges';
import { TurnChangeCollector } from '../src/services/turnChangeCollector';
import { NotFoundError } from '../src/services/workspaceSandbox';

const DAY_MS = 24 * 60 * 60 * 1000;
const NODE = 'n-chat-1';
const MESSAGE = userTurnAssistantId(NODE, 'turn-1');

let dataDir: string;
let scratch: string;

function collect(...events: Parameters<TurnChangeCollector['add']>[0][]): TurnChangeCollector {
  const collector = new TurnChangeCollector();
  for (const event of events) collector.add(event);
  return collector;
}

/** A repository (`.git` directory) or linked worktree (`.git` file) at `dir`, without running git. */
function repo(dir: string, linked = false): string {
  fs.mkdirSync(dir, { recursive: true });
  if (linked) fs.writeFileSync(path.join(dir, '.git'), 'gitdir: /elsewhere\n');
  else fs.mkdirSync(path.join(dir, '.git'));
  return dir;
}

function storeMessage(id = MESSAGE): void {
  getDb().prepare("INSERT INTO messages (id, node_id, role, content, seq, created_at) VALUES (?, ?, 'assistant', 'Done.', 1, 1)").run(id, NODE);
}

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-turn-changes-db-'));
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'michi-turn-changes-files-')));
  process.env.MICHI_DATA_DIR = dataDir;
  closeDb();
  initDb();
  getDb().prepare("INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES ('ws-1', 'W', 'owner-1', 1, 1)").run();
  getDb().prepare("INSERT INTO nodes (id, workspace_id) VALUES (?, 'ws-1')").run(NODE);
});

afterEach(() => {
  closeDb();
  delete process.env.MICHI_CLOUD;
  delete process.env.MICHI_DATA_DIR;
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(scratch, { recursive: true, force: true });
});

describe('the collector', () => {
  test('keeps each path\'s first before and last after', () => {
    const collector = collect(
      { kind: 'file_change', path: '/r/a.ts', before: 'one\n', after: 'two\n' },
      { kind: 'file_change', path: '/r/a.ts', before: 'two\n', after: 'three\n' },
      { kind: 'file_change', path: '/r/b.ts', before: null, after: 'new\n' },
    );
    assert.deepEqual([...collector.entries().files.entries()], [
      ['/r/a.ts', { before: 'one\n', after: 'three\n' }],
      ['/r/b.ts', { before: null, after: 'new\n' }],
    ]);
  });

  test('a later call whose result is unknown makes the after unknown', () => {
    const collector = collect(
      { kind: 'file_change', path: '/r/a.ts', before: 'one\n', after: 'two\n' },
      { kind: 'file_change', path: '/r/a.ts' },
    );
    assert.deepEqual([...collector.entries().files.entries()], [['/r/a.ts', { before: 'one\n' }]]);
  });

  test('a runtime\'s turn diff replaces the one before it', () => {
    const collector = collect({ kind: 'turn_diff', diff: 'first' }, { kind: 'turn_diff', diff: 'second' });
    assert.equal(collector.entries().turnDiff, 'second');
    assert.equal(collect().empty, true);
  });
});

describe('display paths', () => {
  test('a file is named by its path in its repository, a linked worktree included', () => {
    const worktree = repo(path.join(scratch, 'Michi-wt-fix'), true);
    assert.deepEqual([...displayPaths([path.join(worktree, 'backend/src/a.ts')]).values()], ['backend/src/a.ts']);
  });

  test('files of two repositories carry the repository\'s folder name; others stay as given', () => {
    const one = repo(path.join(scratch, 'one'));
    const two = repo(path.join(scratch, 'two'));
    const names = displayPaths([path.join(one, 'a.ts'), path.join(two, 'a.ts'), 'relative/c.ts']);
    assert.deepEqual([...names.values()], ['one/a.ts', 'two/a.ts', 'relative/c.ts']);
  });
});

describe('building a record', () => {
  test('from file contents: an edit with whole-file context, a new file and a deleted one', async () => {
    const root = repo(path.join(scratch, 'repo'));
    const built = await buildTurnChanges(collect(
      { kind: 'file_change', path: path.join(root, 'a.ts'), before: 'one\ntwo\nthree\n', after: 'one\n2\nthree\n' },
      { kind: 'file_change', path: path.join(root, 'b.ts'), before: null, after: 'new\n' },
      { kind: 'file_change', path: path.join(root, 'c.ts'), before: 'gone\n', after: null },
      { kind: 'file_change', path: path.join(root, 'same.ts'), before: 'x\n', after: 'x\n' },
    ));
    assert.ok(built);
    assert.equal(built.state, 'kept');
    assert.equal(built.source, 'file_change');
    assert.deepEqual(built.files.map((file) => [file.path, file.status, file.additions, file.deletions]), [
      ['a.ts', 'M', 1, 1],
      ['b.ts', 'A', 1, 0],
      ['c.ts', 'D', 0, 1],
    ]);
    assert.match(built.patch ?? '', /^diff --git a\/a\.ts b\/a\.ts\n--- a\/a\.ts\n\+\+\+ b\/a\.ts\n@@ -1,3 \+1,3 @@\n one\n-two\n\+2\n three\n/);
  });

  test('a file whose contents are unknown is listed with no counts', async () => {
    const built = await buildTurnChanges(collect({ kind: 'file_change', path: 'big.bin' }));
    assert.deepEqual(built?.files.map((file) => [file.path, file.countsUnknown]), [['big.bin', true]]);
  });

  test('from a runtime\'s turn diff, as it sent it', async () => {
    const diff = 'diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b\n';
    const built = await buildTurnChanges(collect({ kind: 'file_change', path: '/r/ignored.ts', before: 'p', after: 'q' }, { kind: 'turn_diff', diff }));
    assert.deepEqual({ ...built, files: built?.files.map((file) => file.path) }, { files: ['x.ts'], patch: diff, state: 'kept', source: 'turn_diff' });
  });

  test('a turn that changed nothing has no record', async () => {
    assert.equal(await buildTurnChanges(collect({ kind: 'turn_diff', diff: '' })), null);
  });

  test('over 1 MiB, only the file list is kept', async () => {
    const big = `${'x'.repeat(200)}\n`.repeat(Math.ceil(TURN_CHANGES_MAX_BYTES / 201) + 10);
    const built = await buildTurnChanges(collect({ kind: 'file_change', path: 'big.ts', before: null, after: big }));
    assert.equal(built?.state, 'too_large');
    assert.equal(built?.patch, null);
    assert.deepEqual(built?.files.map((file) => file.path), ['big.ts']);
  });
});

describe('the stored record', () => {
  test('is saved under its assistant message and read back', async () => {
    storeMessage();
    await recordTurnChanges({ nodeId: NODE, messageId: MESSAGE, now: 1000, collector: collect({ kind: 'file_change', path: 'a.ts', before: 'a\n', after: 'b\n' }) });
    const record = getTurnChanges(NODE, MESSAGE);
    assert.equal(record?.state, 'kept');
    assert.equal(record?.createdAt, 1000);
    assert.deepEqual(record?.files.map((file) => file.path), ['a.ts']);
  });

  test('the sweep clears diffs older than 30 days and keeps their file list', () => {
    storeMessage();
    storeMessage('a-n-chat-1-turn-2');
    const now = 100 * DAY_MS;
    const files = [{ path: 'a.ts', status: 'M' as const, additions: 1, deletions: 1 }];
    saveTurnChanges({ messageId: MESSAGE, nodeId: NODE, files, patch: 'old', state: 'kept', source: 'file_change', createdAt: now - TURN_CHANGES_KEPT_DAYS * DAY_MS });
    saveTurnChanges({ messageId: 'a-n-chat-1-turn-2', nodeId: NODE, files, patch: 'new', state: 'kept', source: 'file_change', createdAt: now - TURN_CHANGES_KEPT_DAYS * DAY_MS + 1 });
    assert.deepEqual(pruneTurnChanges(now, TURN_CHANGES_KEPT_DAYS, 20), { changed: 1, more: false });
    const cleared = getTurnChanges(NODE, MESSAGE);
    assert.deepEqual({ state: cleared?.state, patch: cleared?.patch, files: cleared?.files }, { state: 'cleared', patch: null, files });
    assert.equal(getTurnChanges(NODE, 'a-n-chat-1-turn-2')?.patch, 'new');
  });

  test('the sweep works in batches', () => {
    for (let i = 0; i < 3; i += 1) {
      storeMessage(`a-n-chat-1-t${i}`);
      saveTurnChanges({ messageId: `a-n-chat-1-t${i}`, nodeId: NODE, files: [], patch: 'p', state: 'kept', source: 'file_change', createdAt: 0 });
    }
    assert.deepEqual(pruneTurnChanges(100 * DAY_MS, TURN_CHANGES_KEPT_DAYS, 2), { changed: 2, more: true });
    assert.deepEqual(pruneTurnChanges(100 * DAY_MS, TURN_CHANGES_KEPT_DAYS, 2), { changed: 1, more: false });
  });

  test('goes when its message does', () => {
    storeMessage();
    saveTurnChanges({ messageId: MESSAGE, nodeId: NODE, files: [], patch: 'p', state: 'kept', source: 'file_change', createdAt: 0 });
    getDb().prepare('DELETE FROM messages WHERE node_id = ?').run(NODE);
    assert.equal(getTurnChanges(NODE, MESSAGE), null);
  });

  test('on a cloud backend, only the workspace\'s owner reads it', () => {
    storeMessage();
    saveTurnChanges({ messageId: MESSAGE, nodeId: NODE, files: [], patch: 'p', state: 'kept', source: 'file_change', createdAt: 0 });
    process.env.MICHI_CLOUD = '1';
    assert.equal(getTurnChanges(NODE, MESSAGE, 'owner-2'), null);
    assert.equal(getTurnChanges(NODE, MESSAGE, 'owner-1')?.patch, 'p');
  });
});

describe('a turn\'s Review from its record', () => {
  const service = () => createReviewService({
    resolveRoot: (_req, workspaceId) => {
      if (workspaceId !== 'ws-1') throw new NotFoundError(workspaceId);
      // The workspace's own folder has no git: the record alone answers.
      return scratch;
    },
  });
  const ref = { kind: 'turn' as const, workspaceId: 'ws-1', nodeId: NODE, turnId: MESSAGE };
  const caller = { user: undefined } as never;

  test('lists the recorded files and serves their diffs, though the files are gone', async () => {
    storeMessage();
    await recordTurnChanges({ nodeId: NODE, messageId: MESSAGE, collector: collect({ kind: 'file_change', path: '/gone/worktree/a.ts', before: 'one\n', after: 'two\n' }) });
    const source = await service().source(caller, ref);
    assert.deepEqual({ files: source.files.map((file) => file.path), turnRecord: source.turnRecord }, { files: ['/gone/worktree/a.ts'], turnRecord: { diffs: 'kept' } });
    const diff = await service().file(caller, ref, '/gone/worktree/a.ts');
    assert.deepEqual(diff.lines, [{ t: '-', o: 1, s: 'one' }, { t: '+', n: 1, s: 'two' }]);
    assert.equal(diff.fullContext, true);
  });

  test('a cleared record lists its files and has no diffs', async () => {
    storeMessage();
    saveTurnChanges({ messageId: MESSAGE, nodeId: NODE, files: [{ path: 'a.ts', status: 'M', additions: 1, deletions: 1 }], patch: null, state: 'cleared', source: 'file_change', createdAt: 0 });
    const source = await service().source(caller, ref);
    assert.deepEqual({ files: source.files.map((file) => file.path), turnRecord: source.turnRecord }, { files: ['a.ts'], turnRecord: { diffs: 'cleared' } });
    await assert.rejects(service().file(caller, ref, 'a.ts'), (error: { status?: number }) => error.status === 404);
  });

  test('another owner\'s workspace reads as absent', async () => {
    await assert.rejects(service().source(caller, { ...ref, workspaceId: 'ws-2' }), (error: { status?: number }) => error.status === 404);
  });
});
