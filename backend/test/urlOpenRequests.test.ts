import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { UrlOpenRequests } from '../src/services/urlOpenRequests';

const scope = { workspaceId: 'workspace', treeId: 'tree', ownerUserId: 'alice' };
describe('agent URL requests', () => {
  it('claims URLs once and only within the complete owner/workspace/tree scope', () => {
    const queue = new UrlOpenRequests();
    const request = queue.enqueue(scope, 'https://example.com', 100);
    for (const other of [{ ...scope, ownerUserId: 'bob' }, { ...scope, workspaceId: 'other' }, { ...scope, treeId: null }]) {
      assert.equal(queue.claim(other, 100), null);
    }
    assert.deepEqual(queue.claim(scope, 100), request);
    assert.equal(queue.claim(scope, 100), null);
  });
  it('expires stale requests instead of reopening on a later visit', () => {
    const queue = new UrlOpenRequests();
    queue.enqueue(scope, 'http://localhost:8080', 100);
    assert.equal(queue.claim(scope, 30100), null);
  });
  it('rejects unsafe URLs and bounds pending work', () => {
    const queue = new UrlOpenRequests();
    for (const url of ['javascript:alert(1)', 'file:///tmp/a', 'https://user:secret@example.com', 'no url']) {
      assert.throws(() => queue.enqueue(scope, url, 100));
    }
    for (let i = 0; i < 8; i++) queue.enqueue(scope, 'https://example.com', 100);
    assert.throws(() => queue.enqueue(scope, 'https://example.com', 100));
  });
});

const command = { kind: 'manage_threads' as const, callerNodeId: 'node', target: 'workspace' as const, operation: 'pin' as const };
describe('acknowledged UI requests', () => {
  it('waits for an ack, claims once, and rejects foreign and unclaimed acknowledgements', async () => {
    const queue = new UrlOpenRequests();
    const result = queue.enqueueCommand(scope, command);
    assert.equal(queue.claim(scope), null, 'legacy URL client leaves commands queued');
    assert.equal(queue.claimCommand({ ...scope, ownerUserId: 'bob' }), null);
    const request = queue.claimCommand(scope)!;
    assert.equal(request.kind, 'manage_threads');
    assert.equal(queue.claimCommand(scope), null);
    for (const other of [{ ...scope, ownerUserId: 'bob' }, { ...scope, workspaceId: 'other' }, { ...scope, treeId: null }]) {
      assert.equal(queue.acknowledge(other, request.id, { status: 'applied' }), false);
    }
    assert.equal(queue.acknowledge(scope, 'missing', { status: 'applied' }), false);
    assert.equal(queue.acknowledge(scope, request.id, { status: 'applied' }), true);
    assert.deepEqual(await result, { status: 'applied' });
    assert.equal(queue.acknowledge(scope, request.id, { status: 'applied' }), false);
  });
  it('returns the window failure', async () => {
    const queue = new UrlOpenRequests();
    const result = queue.enqueueCommand(scope, command);
    const request = queue.claimCommand(scope)!;
    queue.acknowledge(scope, request.id, { status: 'failed', reason: 'Thread is streaming' });
    assert.deepEqual(await result, { status: 'failed', reason: 'Thread is streaming' });
  });
  it('expires unclaimed requests, and ignores a late ack of a claimed request', async () => {
    const queue = new UrlOpenRequests(10);
    assert.deepEqual(await queue.enqueueCommand(scope, command), { status: 'expired', claimed: false });
    assert.equal(queue.claimCommand(scope), null);
    const result = queue.enqueueCommand(scope, command);
    const request = queue.claimCommand(scope)!;
    assert.deepEqual(await result, { status: 'expired', claimed: true });
    assert.equal(queue.acknowledge(scope, request.id, { status: 'applied' }), false);
  });
});
