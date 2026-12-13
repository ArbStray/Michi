import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, getDb, initDb } from '../src/services/db';
import { listThreads, readNode, readNodeOverview, searchMessages } from '../src/services/globalContext';

// The thread tools hand an agent each conversation's link in the form its answer cites it,
// so the answer shows a chip that opens it instead of a bare node id.

let dir: string;
let oldData: string | undefined;
let oldCloud: string | undefined;

beforeEach(() => {
  oldData = process.env.MICHI_DATA_DIR; oldCloud = process.env.MICHI_CLOUD;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-thread-tool-links-'));
  process.env.MICHI_DATA_DIR = dir; delete process.env.MICHI_CLOUD;
  closeDb(); initDb();
  const db = getDb();
  db.prepare("INSERT INTO workspaces(id,name,created_at,updated_at) VALUES ('ws','Mine',1,1)").run();
  db.prepare("INSERT INTO nodes(id,workspace_id,tree_id,kind,status,title,branch_overview) VALUES ('n-guide','ws',NULL,'chat','idle','UX [book] guide',?)")
    .run(JSON.stringify([{ at: 1, text: 'Read 44 books.' }]));
  db.prepare("INSERT INTO trees(id,workspace_id,root_node_id,last_active_at,created_at) VALUES ('t-guide','ws','n-guide',1,1)").run();
  db.prepare("UPDATE nodes SET tree_id = 't-guide' WHERE id = 'n-guide'").run();
  db.prepare("INSERT INTO messages(id,node_id,role,content,seq,created_at) VALUES ('m-1','n-guide','user','the heron codeword',1,1)").run();
});
afterEach(() => {
  closeDb();
  if (oldData === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = oldData;
  if (oldCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = oldCloud;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('read_node and read_node_overview open with the conversation\'s link', () => {
  assert.match(readNode('ws', null, 'n-guide').text, /^# \[UX book guide\]\(michi:\/\/node\/n-guide\) \(n-guide\) — 1 messages, /);
  assert.match(readNodeOverview('ws', null, 'n-guide').text, /^# \[UX book guide\]\(michi:\/\/node\/n-guide\) \(n-guide\) — 1 messages\n/);
});

test('each search_messages match carries its conversation\'s link', async () => {
  const result = await searchMessages('ws', null, 'heron');
  assert.match(result.text, /^- Mine · \[UX book guide\]\(michi:\/\/node\/n-guide\) \(node: n-guide\) user: /m);
});

test('list_threads says once how to link a node', () => {
  const topology = JSON.parse(listThreads('ws', null).text);
  assert.equal(topology.link_nodes_as, '[title](michi://node/<node id>)');
  assert.equal(topology.threads[0].nodes[0].id, 'n-guide');
});
