import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  archiveBot, botActionError, createBot, fetchBotLedger, fetchBotNodeBinding, fetchBotTask, fetchBotTasks, fetchBots,
  markBotTaskDone, stopBotTask, updateBot,
} from './bots';

const ref = { workspaceId: 'w 1', databaseId: 'db', rowId: 'r/1' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function stub(body: unknown, status = 200) {
  const fetchMock = vi.fn().mockResolvedValue(json(body, status));
  vi.stubGlobal('fetch', fetchMock);
  return (n = 0) => {
    const [url, init] = fetchMock.mock.calls[n] as [string, RequestInit | undefined];
    return { url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined };
  };
}

describe('Bot API client', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('calls every BOT_ROUTES entry with its ids escaped and its body', async () => {
    let call = stub({ bots: [] });
    await fetchBots();
    expect(call()).toMatchObject({ method: 'GET' });
    expect(call().url).toMatch(/\/bots$/);

    call = stub({ bot: { id: 'b' } }, 201);
    await expect(createBot({ name: 'Planner' } as never)).resolves.toEqual({ id: 'b' });
    expect(call()).toMatchObject({ method: 'POST', body: { name: 'Planner' } });

    call = stub({ bot: { id: 'b' } });
    await updateBot('b 1', { role: 'x', expectRevision: 3 });
    expect(call()).toMatchObject({ method: 'PATCH', body: { role: 'x', expectRevision: 3 } });
    expect(call().url).toMatch(/\/bots\/b%201$/);

    call = stub({ bot: { id: 'b' } });
    await archiveBot('b');
    expect(call()).toMatchObject({ method: 'POST' });
    expect(call().url).toMatch(/\/bots\/b\/archive$/);

    call = stub({ tasks: [], outgoing: [] });
    await expect(fetchBotTasks('b')).resolves.toEqual({ tasks: [], outgoing: [] });
    expect(call().url).toMatch(/\/bots\/b\/tasks$/);

    call = stub({ task: { title: 't' } });
    await fetchBotTask('b', ref);
    expect(call().url).toMatch(/\/bots\/b\/tasks\/r%2F1\?workspaceId=w\+1&databaseId=db$/);

    call = stub({ task: { title: 't' } });
    await markBotTaskDone('b', ref, 6);
    expect(call()).toMatchObject({ method: 'POST', body: { workspaceId: 'w 1', databaseId: 'db', expectRev: 6 } });
    expect(call().url).toMatch(/\/tasks\/r%2F1\/done$/);

    call = stub({ task: { title: 't' } });
    await stopBotTask('b', ref);
    expect(call()).toMatchObject({ method: 'POST', body: { workspaceId: 'w 1', databaseId: 'db' } });
    expect(call().url).toMatch(/\/tasks\/r%2F1\/stop$/);

    call = stub({ lines: [], cursorSeq: 4, nextBefore: null });
    await expect(fetchBotLedger('b', { before: 9 })).resolves.toEqual({ lines: [], cursorSeq: 4, nextBefore: null });
    expect(call().url).toMatch(/\/bots\/b\/ledger\?before=9$/);

    call = stub({ binding: null });
    await expect(fetchBotNodeBinding('n1')).resolves.toBeNull();
    expect(call().url).toMatch(/\/bot-nodes\/n1$/);
  });

  it("says why it failed in the server's one line, or a fixed one", async () => {
    stub({ error: { code: 'conflict', message: 'The task changed.\nReload it.' } }, 409);
    const error = await markBotTaskDone('b', ref, 1).catch((reason: unknown) => reason);
    expect(botActionError(error, 'Couldn’t mark done.')).toBe('The task changed.');
    stub({}, 500);
    const plain = await stopBotTask('b', ref).catch((reason: unknown) => reason);
    expect(botActionError(plain, 'Couldn’t stop.')).toBe('Couldn’t stop.');
  });
});
