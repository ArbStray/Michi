import { describe, expect, it } from 'vitest';
import { resolvePaneLayout } from './paneLayout';

describe('pane width modes', () => {
  it('ignores invalid custom widths and handles an empty or unmeasured strip', () => {
    expect(resolvePaneLayout({ mode: 'fixed', paneCount: 3, viewportWidth: 1200, defaultPaneWidth: 800, customWidths: [NaN, -2, Infinity] }).widths).toEqual([800, 800, 800]);
    expect(resolvePaneLayout({ paneCount: 0, viewportWidth: 0, defaultPaneWidth: 800 })).toMatchObject({ widths: [], gridTemplateColumns: 'none', overflow: false, paddingRight: 0 });
  });
});

describe('pane at the strip edge', () => {
  const edge = (input: Partial<Parameters<typeof resolvePaneLayout>[0]>) =>
    resolvePaneLayout({ viewportWidth: 1220, padding: 10, gap: 4, defaultPaneWidth: 800, paneCount: 1, ...input }).edgeIndex;

  it('is the last pane when the panes fill the strip', () => {
    expect(edge({})).toBe(0);
    expect(edge({ mode: 'half', paneCount: 2 })).toBe(1);
    // Custom widths that add up to the strip, within half a pixel.
    expect(edge({ mode: 'half', paneCount: 2, customWidths: [596, 600.2] })).toBe(1);
  });

  it('is the last pane of an overflowing strip only when it is full width', () => {
    expect(edge({ mode: 'half', paneCount: 3, customWidths: [700, 700, 5000] })).toBe(2);
    expect(edge({ mode: 'fixed', paneCount: 3 })).toBe(-1);
    expect(edge({ mode: 'half', paneCount: 3, customWidths: [700] })).toBe(-1);
  });

  it('is no pane when the panes leave room on the right or the strip is unmeasured', () => {
    expect(edge({ mode: 'fixed', paneCount: 2, customWidths: [300] })).toBe(-1);
    expect(edge({ viewportWidth: 0, padding: 0 })).toBe(-1);
    expect(edge({ paneCount: 0 })).toBe(-1);
  });
});

describe('a lone pane', () => {
  it('fills the strip in every mode, whatever width it had beside others', () => {
    for (const mode of ['fixed', 'half', 'adaptive'] as const) {
      expect(resolvePaneLayout({ mode, paneCount: 1, viewportWidth: 1220, padding: 10, gap: 4, defaultPaneWidth: 800, customWidths: [320] }))
        .toMatchObject({ widths: [1200], gridTemplateColumns: '1200px', overflow: false, edgeIndex: 0 });
    }
  });
});

describe('pane zoom', () => {
  it('gives the zoomed pane the whole strip and the others no track', () => {
    expect(resolvePaneLayout({ mode: 'half', paneCount: 3, viewportWidth: 1220, padding: 10, gap: 4, defaultPaneWidth: 800, customWidths: [500], zoomedIndex: 1 }))
      .toEqual({ widths: [0, 1200, 0], overflow: false, paddingRight: 10, gridTemplateColumns: '1200px', edgeIndex: 1, splitMax: null });
    // One pane is already full width; an index outside the strip is no zoom.
    expect(resolvePaneLayout({ paneCount: 1, viewportWidth: 900, defaultPaneWidth: 800, zoomedIndex: 0 }).gridTemplateColumns).toBe('900px');
    expect(resolvePaneLayout({ mode: 'half', paneCount: 2, viewportWidth: 1000, defaultPaneWidth: 800, zoomedIndex: 2 }).widths).toEqual([500, 500]);
  });
});

describe('two-pane split', () => {
  // 1200 available, 1196 between the two panes.
  const split = (input: Partial<Parameters<typeof resolvePaneLayout>[0]>) =>
    resolvePaneLayout({ viewportWidth: 1220, padding: 10, gap: 4, defaultPaneWidth: 800, paneCount: 2, mode: 'half', ...input });

  it('gives the right pane what the left leaves, so the pair fills the strip', () => {
    expect(split({ customWidths: [700] })).toMatchObject({ widths: [700, 496], overflow: false, edgeIndex: 1, splitMax: 916 });
    expect(split({ customWidths: [400] }).widths).toEqual([400, 796]);
    // The right pane's own saved width waits for a third pane.
    expect(split({ customWidths: [700, 900] }).widths).toEqual([700, 496]);
    expect(split({ mode: 'adaptive', customWidths: [700] }).widths).toEqual([700, 496]);
  });

  it('keeps both panes at least SPLIT_PANE_MIN wide', () => {
    expect(split({ customWidths: [1100] }).widths).toEqual([916, 280]);
    expect(split({ customWidths: [100] }).widths).toEqual([280, 916]);
  });

  it('leaves fixed widths, three panes and a strip too narrow to split alone', () => {
    expect(split({ mode: 'fixed', customWidths: [700] })).toMatchObject({ widths: [700, 800], overflow: true, splitMax: null });
    expect(split({ paneCount: 3, customWidths: [700] }).widths).toEqual([700, 598, 598]);
    expect(split({ viewportWidth: 580, customWidths: [400] })).toMatchObject({ widths: [400, 278], splitMax: null });
  });
});

describe('beside the docked ⌘J panel', () => {
  // A 1260px strip with a 420px panel docked beside it: 840 left to the strip.
  const docked = (input: Partial<Parameters<typeof resolvePaneLayout>[0]>) =>
    resolvePaneLayout({ viewportWidth: 840, sizingWidth: 1260, defaultPaneWidth: 600, paneCount: 2, mode: 'half', ...input });

  it('keeps two or more panes at the widths they have without it, and the strip scrolls', () => {
    expect(docked({})).toMatchObject({ widths: [630, 630], overflow: true, paddingRight: 105, splitMax: 980 });
    expect(docked({ customWidths: [700] }).widths).toEqual([700, 560]);
    expect(docked({ paneCount: 3 }).widths).toEqual([630, 630, 630]);
    expect(docked({ mode: 'fixed' }).widths).toEqual([600, 600]);
  });

  it('never makes a pane wider than the strip it shows in', () => {
    expect(docked({ viewportWidth: 500 }).widths).toEqual([500, 500]);
    expect(docked({ customWidths: [900] }).widths).toEqual([840, 360]);
  });

  it('leaves a lone pane and a zoomed one to the strip as it is', () => {
    expect(docked({ paneCount: 1 })).toMatchObject({ widths: [840], overflow: false });
    expect(docked({ zoomedIndex: 1 }).widths).toEqual([0, 840]);
  });
});
