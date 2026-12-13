import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { executeFind } from '../src/agents/tools/find';
import { executeGrep } from '../src/agents/tools/grep';

test('grep reports skipped entries even when there are no matches', async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'michi-grep-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(path.join(cwd, '.gitignore'), '*.log\nignored/\n');
  await writeFile(path.join(cwd, 'skip.log'), 'needle');
  await mkdir(path.join(cwd, 'ignored'));
  await mkdir(path.join(cwd, 'node_modules'));
  await symlink('absent', path.join(cwd, 'broken'));
  await writeFile(path.join(cwd, 'large'), Buffer.alloc(1024 * 1024 + 1));
  const result = await executeGrep({ pattern: 'needle' }, cwd);
  assert.equal(result.isError, undefined);
  assert.deepEqual(result.content, [{ type: 'text', text: '(no matches for /needle/)\n\n[skipped: files >1 MB: 1, unreadable entries: 1, .gitignore files: 1, .gitignore directories: 1, default entries: 1]' }]);
  await writeFile(path.join(cwd, 'match.txt'), 'needle');
  const matched = await executeGrep({ pattern: 'needle' }, cwd);
  assert.deepEqual(matched.content, [{ type: 'text', text: 'match.txt:1:needle\n\n[skipped: files >1 MB: 1, unreadable entries: 1, .gitignore files: 1, .gitignore directories: 1]' }]);
  const found = await executeFind({ pattern: 'absent' }, cwd);
  assert.deepEqual(found.content, [{ type: 'text', text: '(no files match "absent")\n\n[skipped unreadable entries: 1]' }]);
});
