import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const migration = (name: string) => readFileSync(path.join(__dirname, '../src/db/migrations', name), 'utf8');
const row = (db: DatabaseSync, sql: string) => ({ ...(db.prepare(sql).get() as Record<string, unknown>) });

test('P2 rebuild preserves P1 requests and indexes, and accepts both new operations', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(migration('0135_peer_requests.sql'));
    db.exec(`INSERT INTO peer_inbound_requests (source_machine_id,request_id,source_machine_name,caller_connection_id,op,args_hash,
      workspace_id,node_id,turn_id,text,from_node_id,from_title,hop,reply_returns,state,created_at,updated_at)
      VALUES ('source','request','Mac','conn','start_thread','hash','ws','node','turn','task','caller','title',1,1,'awaiting_approval',1,1);
      INSERT INTO peer_outbound_requests (request_id,connection_id,machine_id,op,request,workspace_id,caller_node_id,reply_hop,wake,state,created_at,updated_at)
      VALUES ('request','conn','machine','start_thread','{}','ws','caller',2,1,'unknown',1,1);`);
    const inbound = row(db, 'SELECT * FROM peer_inbound_requests');
    const outbound = row(db, 'SELECT * FROM peer_outbound_requests');
    db.exec(migration('0137_peer_work.sql'));
    const { payload, entity_id, ...rest } = row(db, 'SELECT * FROM peer_inbound_requests');
    assert.deepEqual(rest, inbound);
    assert.equal(payload, null);
    assert.equal(entity_id, null);
    const { run, job, ...out } = row(db, 'SELECT * FROM peer_outbound_requests');
    assert.deepEqual(out, outbound);
    assert.equal(run, null);
    assert.equal(job, null);
    for (const op of ['start_run', 'create_scheduled_job']) {
      db.prepare('UPDATE peer_inbound_requests SET op = ?, entity_id = ?, payload = ?').run(op, 'fixed-id', '{}');
      db.prepare('UPDATE peer_outbound_requests SET op = ?').run(op);
    }
    const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((index) => (index as { name: string }).name);
    assert.ok(indexes.includes('idx_peer_inbound_open'));
    assert.ok(indexes.includes('idx_peer_outbound_open'));
    assert.throws(() => db.exec("UPDATE peer_inbound_requests SET op = 'other'"), /CHECK/);
  } finally { db.close(); }
});
