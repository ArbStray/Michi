import { describe, it, expect } from 'vitest';
import { caretKebabClearance, SIDEBAR_ROW_GEOM } from './sidebarRowStyle';

describe('caretKebabClearance', () => {
  it('never goes negative', () => {
    expect(caretKebabClearance(SIDEBAR_ROW_GEOM)).toBeGreaterThanOrEqual(0);
  });
});
