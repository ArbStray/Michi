import { SERVER_PREF_KEYS } from 'michi-shared';
import { PREF_STORAGE } from './prefs';

describe('where prefs are kept', () => {
  it('keeps on the backend exactly the keys it persists', () => {
    const server = Object.entries(PREF_STORAGE).filter(([, where]) => where === 'server').map(([key]) => key);
    expect(server.sort()).toEqual([...SERVER_PREF_KEYS].sort());
  });
});
