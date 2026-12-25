import { afterEach, expect, it, vi } from 'vitest';
import { saveChatModelSelection } from './sessions';

afterEach(() => vi.unstubAllGlobals());

it('posts a deferred selection and returns the running and pending selections separately', async () => {
  const body = { ok: true, currentModelId: 'sonnet', reasoning: 'low',
    pendingModelChange: { runtimeId: 'claude', modelId: 'opus', reasoning: 'high', source: 'user' } };
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(body)));
  vi.stubGlobal('fetch', fetch);
  expect(await saveChatModelSelection('n1', { modelId: 'opus' })).toEqual({
    currentModelId: 'sonnet', reasoning: 'low', pendingModelChange: body.pendingModelChange,
  });
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ modelId: 'opus', defer: true });
});

it('does not turn a failed save into a local model change', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'Unsupported selection' }), { status: 400 })));
  await expect(saveChatModelSelection('n1', { reasoning: 'high' })).rejects.toThrow('Unsupported selection');
});
