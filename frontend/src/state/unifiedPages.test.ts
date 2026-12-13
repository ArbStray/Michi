import { afterEach, describe, expect, it, vi } from 'vitest';

const fetchPersistenceCapabilities = vi.hoisted(() => vi.fn());
vi.mock('../services/api/persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('../services/api/persistence')>(),
  fetchPersistenceCapabilities,
}));

import { backendHasUnifiedPages, pinnedNotesSupported, resetUnifiedPagesForTests } from './unifiedPages';

afterEach(() => { resetUnifiedPagesForTests(); fetchPersistenceCapabilities.mockReset(); });

describe('pinnedNotesSupported', () => {
  it('says yes only for a backend that keeps unified pages and note anchors', async () => {
    fetchPersistenceCapabilities.mockImplementation(async (id: string) => ({
      a: { unifiedPages: 'v1', pageNoteAnchors: 'v1' }, b: { unifiedPages: 'v1' }, c: { pageNoteAnchors: 'v1' },
    }[id]));
    for (const id of ['a', 'b', 'c']) await backendHasUnifiedPages(id);
    expect(['a', 'b', 'c', 'unasked'].map(pinnedNotesSupported)).toEqual([true, false, false, false]);
  });
});
