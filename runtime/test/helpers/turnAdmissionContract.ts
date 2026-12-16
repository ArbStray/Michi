import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';
import type { AgentSession, CompactResult } from '../../src/contract/types';

export interface AdmissionFixture {
  session: Pick<AgentSession, 'send' | 'steer'> & { compact(): Promise<CompactResult> };
  compactStarted(): Promise<void>;
  finishCompact(success: boolean): void;
  turnStarted(): Promise<void>;
  finishTurn(): void;
  requests(): number;
}

export function turnAdmissionContract(name: string, fixture: (t: TestContext) => Promise<AdmissionFixture>): void {
  describe(`${name} turn admission`, () => {
    for (const success of [true, false]) {
      it(`owns idle compaction until native ${success ? 'completion' : 'failure'}`, async (t) => {
        const f = await fixture(t);
        const compact = f.session.compact();
        await f.compactStarted();
        try {
          const before = f.requests();
          assert.equal((await f.session.steer!('during compact')).accepted, false);
          const rejected = f.session.send('too early');
          await assert.rejects(rejected.next());
          assert.equal((await f.session.compact()).started, false);
          assert.equal(f.requests(), before, 'a rejected operation never reaches the native session');
        } finally {
          f.finishCompact(success);
          await compact;
        }
        assert.equal((await compact).started, success);
        const next = f.session.send('after compact');
        const first = next.next();
        await f.turnStarted();
        f.finishTurn();
        const events = [(await first).value];
        for await (const event of next) events.push(event);
        assert.equal(events.filter((event) => event?.kind === 'turn_end').length, 1);
        assert.equal(events.some((event) => event?.kind === 'compaction_start'), false);
      });
    }

    it('keeps ownership after the terminal event until the consumer closes the iterator', async (t) => {
      const f = await fixture(t);
      const turn = f.session.send('first');
      let event = turn.next();
      await f.turnStarted();
      f.finishTurn();
      while ((await event).value?.kind !== 'turn_end') {
        assert.equal((await event).done, false);
        event = turn.next();
      }
      try {
        await assert.rejects(f.session.send('overlap').next());
        assert.equal((await f.session.steer!('after completion')).accepted, false);
      } finally {
        await turn.return?.();
      }
      const next = f.session.send('second');
      const first = next.next();
      await f.turnStarted();
      f.finishTurn();
      await first;
      for await (const _event of next) { /* drain */ }
    });
  });
}

export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
