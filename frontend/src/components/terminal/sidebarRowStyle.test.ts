import { describe, it, expect } from 'vitest';
import { activityIndent, caretKebabClearance, conversationRowBlock, rowPadding, sidebarRowGeom, spinePadding } from './sidebarRowStyle';

const desktop = sidebarRowGeom(false);
const phone = sidebarRowGeom(true);

describe('caretKebabClearance', () => {
  it('never goes negative', () => {
    expect(caretKebabClearance(desktop)).toBeGreaterThanOrEqual(0);
    expect(caretKebabClearance(phone)).toBeGreaterThanOrEqual(0);
  });
});

describe('sidebarRowGeom', () => {
  it('starts every desktop label on one spine: the row’s fill 4px in, its text at 12, a branch 14 further per level', () => {
    // Where a bleeding row's box starts and ends, from the sidebar's edges.
    expect([desktop.inset - desktop.bleedLeft, desktop.inset - desktop.bleedRight]).toEqual([4, 10]);
    expect(rowPadding(desktop)).toEqual({ paddingLeft: '8px', paddingRight: '10px' });
    expect(rowPadding(desktop, desktop.branchStep).paddingLeft).toBe('22px');
    expect(rowPadding(desktop, 2 * desktop.branchStep).paddingLeft).toBe('36px');
    // A plain element in the list's inset lands on the same spine.
    expect(desktop.inset + parseFloat(spinePadding(desktop, desktop.titleX))).toBe(12);
    // No folder glyph before a workspace's name and no gutter for a pin star: threads start under the name.
    expect([desktop.flush, desktop.workspaceIconSlot, activityIndent(desktop)]).toEqual([true, 0, 0]);
  });

  it('leaves the phone drawer as it was: rows inside the gutter, threads past the folder glyph, 12 per level', () => {
    expect([phone.inset - phone.bleedLeft, phone.inset - phone.bleedRight]).toEqual([10, 10]);
    expect(rowPadding(phone)).toEqual({ paddingLeft: '2px', paddingRight: '10px' });
    expect(rowPadding(phone, phone.workspaceIconSlot).paddingLeft).toBe('21px');
    expect([phone.flush, phone.workspaceIconSlot, phone.branchStep, activityIndent(phone)]).toEqual([false, 19, 12, 12]);
  });

  it('keeps the right side, and the area sidebars’ nested-page step, the same on both', () => {
    expect(rowPadding(desktop).paddingRight).toBe(rowPadding(phone).paddingRight);
    expect([desktop.indentStep, phone.indentStep]).toEqual([12, 12]);
    expect([desktop.rightGap, phone.rightGap]).toEqual([20, 20]);
  });
});

describe('conversationRowBlock', () => {
  it('lets the desktop\'s conversation rows take the Sidebar\'s --sb-conv-* and falls back to every row\'s padding and margin', () => {
    expect(conversationRowBlock(desktop)).toEqual({
      paddingTop: 'var(--sb-conv-py, var(--sb-row-py, 4px))',
      paddingBottom: 'var(--sb-conv-pb, calc(var(--sb-row-py, 4px) + 1px))',
      marginBlock: 'var(--sb-conv-my, 1px)',
    });
    // A row without sidebar.css's margin (a claimed Scheduled job) gets none here either.
    expect(conversationRowBlock(desktop, false).marginBlock).toBeUndefined();
  });

  it('leaves the phone drawer\'s rows on --sb-row-py, the bottom 1px more, with sidebar.css\'s margin', () => {
    expect(conversationRowBlock(phone)).toEqual({
      paddingTop: 'var(--sb-row-py, 4px)',
      paddingBottom: 'calc(var(--sb-row-py, 4px) + 1px)',
    });
  });
});
