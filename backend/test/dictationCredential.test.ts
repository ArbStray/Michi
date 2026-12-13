import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readDictationCredential } from '../src/agents/kiro/kiroAuth';

const arn = 'arn:aws:codewhisperer:us-east-1:123456789012:profile/abcdefgh1234';

test('dictation projects only request credentials and maps store failures to safe codes', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dictation-auth-'));
  const path = join(dir, 'data.sqlite3');
  const read = (open?: Parameters<typeof readDictationCredential>[0]) => readDictationCredential(open, [path]);
  assert.equal(read(), 'sign_in');
  assert.equal(existsSync(path), false);
  const db = new DatabaseSync(path);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  assert.equal(read(), 'unavailable');
  db.exec('CREATE TABLE auth_kv(key TEXT PRIMARY KEY, value TEXT); CREATE TABLE state(key TEXT PRIMARY KEY, value TEXT)');
  assert.equal(read(), 'sign_in');
  db.prepare('INSERT INTO state VALUES (?, ?)').run('api.codewhisperer.profile', JSON.stringify({ arn }));
  const update = db.prepare("INSERT OR REPLACE INTO auth_kv VALUES ('kirocli:odic:token', ?)");
  const token = 'fixture-dictation-bearer';
  const value = (expiry: number) => JSON.stringify({ access_token: token, expires_at: new Date(expiry).toISOString(), refresh_token: 'fixture-refresh', region: 'wrong' });
  update.run(value(Date.now() + 600_000));
  let calls = 0;
  assert.equal(read((...args) => { calls++; assert.deepEqual(args, [token, arn, 'us-east-1']); }), undefined);
  assert.equal(calls, 1);
  assert.equal(read(() => { throw new Error(token); }), 'connection_lost');
  db.exec('BEGIN EXCLUSIVE');
  assert.equal(read(), 'unavailable');
  db.exec('ROLLBACK');
  for (const raw of [value(Date.now() + 60_000), value(Date.now() - 1000), `invalid-${token}`]) {
    update.run(raw);
    assert.equal(read(() => { calls++; }), 'sign_in');
  }
  assert.equal(calls, 1);
  update.run(value(Date.now() + 600_000));
  db.prepare('UPDATE state SET value=?').run(JSON.stringify({ arn: arn.replace('us-east-1', 'us-west-2') }));
  assert.equal(read(), 'unavailable');
  db.prepare('UPDATE state SET value=?').run('invalid json');
  assert.equal(read(), 'sign_in');
});
