import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatHub } from '../src/agents/chatHub';
import type { AgentSession, AgentTurnInput } from '../src/agents/types';
import type { NormalizedEvent } from '../src/services/chatEvents';
import * as repository from '../src/services/dbRepository';
import { botFixture } from './helpers/bots';
import { chatOwner } from './helpers/owners';

for (const requested of [false, true]) {
  for (const end of ['end_turn', 'error', 'cancel', 'cancelled', 'throw'] as const) {
    test(`${requested ? 'requested self' : 'ordinary'} turn carries Bot context; delivery with ${end}`, async t => {
      const { services, advanced } = botFixture();
      t.mock.method(repository, 'listMessages', () => []);
      let input: AgentTurnInput | undefined;
      const session: AgentSession = {
        id: 'main', owner: chatOwner('main'), runtimeId: 'fake',
        getHistory: () => [], getPendingAssistant: () => undefined, cancel() {},
        async *send(_text, next) {
          input = next;
          assert.deepEqual(advanced, [], 'no cursor advance before delivery');
          if (end === 'throw') throw new Error('runtime failed');
          yield { kind: 'turn_end', stopReason: end } as NormalizedEvent;
        },
      };
      const hub = new ChatHub({
        botServices: services, retentionMs: 1, titleGenerator: null, workspaceIdForNode: () => 'ws',
        lookupDurableTurn: () => null, pageManifestBuilder: () => '', memoryInjector: null,
        instructionsInjector: null, delegationInjector: null,
        persistence: { begin() {}, checkpoint() {}, finalize() {} },
      });
      const args = { chatId: 'main', nodeId: 'main', text: 'wake', ownerUserId: 'owner', session };
      const started = requested
        ? await hub.startRequestedSelfTurn({ ...args, turnId: `requested-${end}` })
        : await hub.startTurn(args);
      await started.done;
      assert.match(input?.instructionsContext ?? '', /Builder · Main chat/);
      assert.deepEqual(advanced, end === 'end_turn' ? [12] : []);
    });
  }
}

test('ordinary chat sends no Bot header in either turn path', async () => {
  const { services } = botFixture();
  const inputs: Array<AgentTurnInput | undefined> = [];
  const session: AgentSession = {
    id: 'ordinary', owner: chatOwner('ordinary'), runtimeId: 'fake',
    getHistory: () => [], getPendingAssistant: () => undefined, cancel() {},
    async *send(_text, input) { inputs.push(input); yield { kind: 'turn_end', stopReason: 'end_turn' } as NormalizedEvent; },
  };
  const hub = new ChatHub({
    botServices: services, retentionMs: 1, titleGenerator: null, workspaceIdForNode: () => 'ws',
    lookupDurableTurn: () => null, pageManifestBuilder: () => '', memoryInjector: null,
    instructionsInjector: null, delegationInjector: null,
    persistence: { begin() {}, checkpoint() {}, finalize() {} },
  });
  const args = { chatId: 'ordinary', nodeId: 'ordinary', ownerUserId: 'owner', text: 'hello', session };
  await (await hub.startTurn(args)).done;
  await (await hub.startRequestedSelfTurn({ ...args, turnId: 'request' })).done;
  assert.deepEqual(inputs.map(input => input?.instructionsContext), [undefined, undefined]);
});

test('every Bot turn, main chat or task session, carries Michi Memory in both turn paths, also for a Bot stored with its own memory', async t => {
  const { services, bot } = botFixture();
  assert.equal(bot.memoryMode, 'own', 'a row written before Bot memory was dropped (2d5e97fbe)');
  t.mock.method(repository, 'listMessages', () => []);
  const prepared: string[] = [];
  const memoryInjector = {
    prepare: (request: { nodeId: string }) => { prepared.push(request.nodeId); return { text: `MICHI MEMORY for ${request.nodeId}`, delivered() {} }; },
    forget() {},
  };
  const inputs: Array<AgentTurnInput | undefined> = [];
  const hub = new ChatHub({
    botServices: services, retentionMs: 1, titleGenerator: null, workspaceIdForNode: () => 'ws',
    lookupDurableTurn: () => null, pageManifestBuilder: () => '', memoryInjector: memoryInjector as never,
    instructionsInjector: null, delegationInjector: null,
    persistence: { begin() {}, checkpoint() {}, finalize() {} },
  });
  for (const nodeId of ['main', 'task']) {
    const session: AgentSession = {
      id: nodeId, owner: chatOwner(nodeId), runtimeId: 'fake',
      getHistory: () => [], getPendingAssistant: () => undefined, cancel() {},
      async *send(_text, input) { inputs.push(input); yield { kind: 'turn_end', stopReason: 'end_turn' } as NormalizedEvent; },
    };
    const args = { chatId: nodeId, nodeId, ownerUserId: 'owner', text: 'hello', session };
    await (await hub.startTurn(args)).done;
    await (await hub.startRequestedSelfTurn({ ...args, turnId: `wake-${nodeId}` })).done;
  }
  assert.deepEqual(prepared, ['main', 'main', 'task', 'task']);
  assert.deepEqual(inputs.map(input => input?.memoryContext), ['main', 'main', 'task', 'task'].map(id => `MICHI MEMORY for ${id}`));
  assert.ok(inputs.every(input => !/Keep it small/.test(input?.instructionsContext ?? '')), 'the stored own memory text is never sent');
});
