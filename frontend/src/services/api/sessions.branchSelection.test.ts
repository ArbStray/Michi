import { afterEach, expect, it, vi } from 'vitest';
import { ensureSession } from './sessions';

afterEach(() => vi.restoreAllMocks());

it('sends the branch-only selection with the child session request', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
    chatId: 'child', currentModeId: null, resumeStrategy: 'fresh', runtimeId: 'claude', modelId: 'sonnet', reasoning: 'high',
  }), { status: 200 }));
  const branchSelection = { runtimeId: 'claude', modelId: 'sonnet', reasoning: 'high' as const };
  const result = await ensureSession({ nodeId: 'child', branchSelection });
  expect(String(fetch.mock.calls[0][0])).toMatch(/\/nodes\/child\/ensure-session$/);
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).branchSelection).toEqual(branchSelection);
  expect(result).toMatchObject({ runtimeId: 'claude', modelId: 'sonnet', reasoning: 'high' });
});
