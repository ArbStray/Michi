// The shared geometry keeps workspace labels, threads and nested branches
// on the same text spines as the sidebar gutter changes. There are two of it:
// the desktop's, where every label starts on one spine, and the phone
// drawer's (sidebarRowGeom).

/** Every sidebar row's current fill: a foreground overlay (the `--sb-card-*`
 *  block in index.css), so it tints the CSS glass and native vibrancy alike and
 *  stays a step above the hover overlay (sidebarCurrentFill.css.test.js). */
export const CARD_FILL = 'var(--sb-card-fill)';
export const CARD_FILL_SELECT = 'var(--sb-card-fill-select)';

type SidebarRowStyle =
  | 'classic'
  | 'rounded-inset'
  | 'square-inset'
  | 'square-full';

export interface RowGeom {
  style: SidebarRowStyle;
  /** True for the three B modes; false for `classic`. */
  isCard: boolean;
  /** Horizontal gutter between the scroll container and the sidebar edges. */
  inset: number;
  /** Row corner radius. */
  radius: number;
  /** How far each row's box is pulled back out past the container inset, on
   *  its left and on its right. `classic` cancels the inset entirely
   *  (full-bleed so its borderLeft hugs the true edge); the B modes keep the
   *  row inside the gutter so the fill reads as a contained block. The
   *  desktop's flush rows reach 6px out on the left, so the fill starts 4px
   *  from the sidebar's edge and its text has 8px of it before the spine. */
  bleedLeft: number;
  bleedRight: number;
  /** Width of the left edge indicator strip. 0 in B modes — there the focus
   *  fill carries selection, and "open but idle" is a separate inset bar. */
  barW: number;
  /** Absolute x of the row title. */
  titleX: number;
  /** Per-depth indent step: nested pages in the area sidebars, and the room
   *  Activity's rows leave for a gutter star (activityIndent). */
  indentStep: number;
  /** How far a branch row's title steps in past its parent's, per level. */
  branchStep: number;
  /** Desktop (owner 2026-12-23): every label starts on the one spine, titleX.
   *  A workspace header has no folder glyph, so its threads sit under its
   *  name's first letter and a folded one keeps its › showing; the › of
   *  Earlier and Scheduled follows the word; a pin star stands at the title
   *  line's end instead of in a gutter the rows no longer have. The phone
   *  drawer keeps the folder, the gutter star and the leading ›. */
  flush: boolean;
  /** Absolute x where the branch text block starts. */
  guideX: number;
  /** Absolute x of a depth-1 branch title. */
  branchX: number;
  /** Gap kept clear on the right, measured from the sidebar's right edge. */
  rightGap: number;
  /** Leading chevron (classic) vs. a trailing expand caret (B modes). */
  chevronLeading: boolean;
  /** Render the workspace-name subtitle INSIDE the row container, so the focus
   *  fill covers both lines. Classic keeps it as a sibling div below the row. */
  subtitleInRow: boolean;
  /** Reserved: a vertical guide line down the branch block. Off everywhere —
   *  in practice it read as a stray rule next to the indent it was reinforcing,
   *  and the indent alone carries depth fine. Two more connectors were tried
   *  and dropped for the same reason: a short corner in front of each branch,
   *  and those corners joined into one tee/corner trunk per thread. */
  guideLine: boolean;
  /** Structure view renders the workspace as a quiet group header (same shape
   *  as Activity's Today/Yesterday) rather than a clickable row. */
  workspaceAsHeader: boolean;
  /** Width the workspace header's folder glyph takes up before the name: glyph
   *  + gap. A workspace's threads and branches step in by the same amount, so
   *  they line up under the workspace NAME and the glyph hangs in the gutter.
   *  0 in classic, which lays its own folder glyph out with inline literals. */
  workspaceIconSlot: number;
}

/** Compact spine ladder shared by every B mode. In the phone drawer workspace
 *  titles and threads start at 31px, after the folder slot, and branches add
 *  12px per level. On the desktop everything starts at 12px and branches add
 *  14px per level. */
const B_TITLE_X = 12;
const B_INDENT_STEP = 12;
const B_RIGHT_GAP = 20;
/** Folder glyph in the workspace header (see WorkspaceRow) and the gap after it. */
export const WORKSPACE_ICON_SIZE = 15;
export const WORKSPACE_ICON_GAP = 4;
/** A desktop row's fill starts this far from the sidebar's edge, and a branch steps this far past its parent. */
const FLUSH_ROW_X = 4;
const FLUSH_BRANCH_STEP = 14;

function bMode(style: SidebarRowStyle, inset: number, radius: number, flush = false): RowGeom {
  return {
    style,
    isCard: true,
    inset,
    radius,
    bleedLeft: flush ? Math.max(0, inset - FLUSH_ROW_X) : 0,
    bleedRight: 0,
    barW: 0,
    titleX: B_TITLE_X,
    indentStep: B_INDENT_STEP,
    branchStep: flush ? FLUSH_BRANCH_STEP : B_INDENT_STEP,
    flush,
    guideX: B_TITLE_X,
    branchX: B_TITLE_X + (flush ? FLUSH_BRANCH_STEP : B_INDENT_STEP),
    rightGap: B_RIGHT_GAP,
    chevronLeading: false,
    subtitleInRow: true,
    guideLine: false,
    workspaceAsHeader: true,
    workspaceIconSlot: flush ? 0 : WORKSPACE_ICON_SIZE + WORKSPACE_ICON_GAP,
  };
}

/** The classic rows' gutter beside the sidebar edges, in px (the B modes pin their own). */
const CLASSIC_INSET = 2;

/** @param style  the active pref
 *  @param flush  the desktop's one spine; the phone drawer's rows are not */
function rowGeom(style: SidebarRowStyle, flush = false): RowGeom {
  const insetPref = CLASSIC_INSET;
  switch (style) {
    case 'rounded-inset':
      return bMode('rounded-inset', 10, 4, flush);
    case 'square-inset':
      return bMode('square-inset', 8, 0);
    case 'square-full':
      return bMode('square-full', 0, 0);
    case 'classic':
    default:
      return {
        style: 'classic',
        isCard: false,
        inset: insetPref,
        radius: 0,
        bleedLeft: insetPref,
        bleedRight: insetPref,
        barW: 2,
        // border(2) + paddingLeft(8 + inset) + chevron(12) + gap(5)
        titleX: 27 + insetPref,
        indentStep: 10,
        branchStep: 10,
        flush: false,
        guideX: 0,
        branchX: 2 + (8 + 10 + insetPref) + 12 + 6,
        rightGap: 10 + insetPref,
        chevronLeading: true,
        subtitleInRow: false,
        guideLine: false,
        workspaceAsHeader: false,
        workspaceIconSlot: 0,
      };
  }
}

/** Row padding for a row whose box bleeds (a Row: thread, branch, workspace
 *  header, Earlier, Scheduled), given an extra indent in px.
 *  Content lands at `titleX + indent` regardless of inset/bleed:
 *    boxX(inset - bleedLeft) + barW + paddingLeft  ==  titleX + indent
 *  Classic keeps its own inline literals, so this is only used by B modes. */
export function rowPadding(g: RowGeom, indent = 0): { paddingLeft: string; paddingRight: string } {
  return {
    paddingLeft: `${g.titleX + indent - (g.inset - g.bleedLeft) - g.barW}px`,
    paddingRight: `${g.rightGap - (g.inset - g.bleedRight)}px`,
  };
}

/** Left padding for a plain (non-row) element that should sit on an absolute
 *  spine — section labels, "Show more", empty states. These are children of the
 *  inset container and get no negative margin, so they simply subtract it. A
 *  Row takes rowPadding instead: its box starts before the inset. */
export function spinePadding(g: RowGeom, x: number): string {
  return `${x - g.inset}px`;
}

/** Horizontal space the hover-revealed ⋯ occupies at a thread or branch row's
 *  right edge in card modes, measured to its visible 22px hover box: the box
 *  ends 8px from the row edge, 3px clear of the 2px rail at `right: 3`
 *  (`[data-sidebar-row] > .row-kebab` in index.css). The wrapper is `right: 0`
 *  against the row's PADDING box. Counting the 16px layout footprint instead
 *  left the box 3px wider on each side than this reserve, on the caret and on
 *  the rail. */
const KEBAB_FOOTPRINT = 22 + 8;
/** Air between the trailing expand caret and the kebab's hover box. */
const CARET_KEBAB_GAP = 2;

/** Right margin the trailing expand caret needs so the ⋯ never lands on top of
 *  it.
 *
 *  The caret is a flex item inside the row's CONTENT box — already inset by
 *  `rowPadding().paddingRight` — while the kebab is absolute against the padding
 *  box. So a mode with a wider right padding needs LESS margin, and a single
 *  shared constant necessarily over-reserves for one of them: at 22 everywhere,
 *  the inset modes pushed the caret 14px further in than needed and the
 *  caret/⋯ cluster ate visibly too much of the row.
 *
 *  Reserved unconditionally rather than only while hovered, so the caret doesn't
 *  jump sideways as the pointer enters the row. */
export function caretKebabClearance(g: RowGeom): number {
  if (!g.isCard) return 0;
  const paddingRight = parseFloat(rowPadding(g).paddingRight);
  return Math.max(0, KEBAB_FOOTPRINT + CARET_KEBAB_GAP - paddingRight);
}

/** A conversation row's vertical box in card modes: a thread row, in By
 *  workspace and in Recent, and Recent's Scheduled job row, which is built to
 *  match it. Every density's rows sit on `--sb-row-py` with the bottom 1px
 *  more, so the text is optically centred, and sidebar.css's 1px margin
 *  between them. On the desktop the Sidebar can give conversation rows their
 *  own `--sb-conv-*` (Comfortable, owner 2026-12-23: 6px over the line, 7px
 *  under it and no margin, 34px top to top); without them, as in Compact and
 *  Airy, they fall back to those values. The phone drawer keeps them as they
 *  were, without the `--sb-conv-*` reads.
 *
 *  @param spaced  the row carries sidebar.css's margin (`[data-sidebar-row]`) */
export function conversationRowBlock(g: RowGeom, spaced = true): {
  paddingTop: string;
  paddingBottom: string;
  marginBlock?: string;
} {
  if (!g.flush) {
    return { paddingTop: 'var(--sb-row-py, 4px)', paddingBottom: 'calc(var(--sb-row-py, 4px) + 1px)' };
  }
  return {
    paddingTop: 'var(--sb-conv-py, var(--sb-row-py, 4px))',
    paddingBottom: 'var(--sb-conv-pb, calc(var(--sb-row-py, 4px) + 1px))',
    ...(spaced ? { marginBlock: 'var(--sb-conv-my, 1px)' } : {}),
  };
}

/** Extra indent for Activity's rows in card modes: one branch step, so the pin
 *  star hung in a thread's gutter (PIN_MARK_LEAD, ThreadRow) clears the sidebar
 *  edge. Structure view's threads already sit a folder slot in. None on the
 *  desktop, whose star is at the title line's end. */
export function activityIndent(g: RowGeom): number {
  return g.isCard && !g.flush ? g.indentStep : 0;
}

/** Vertical gap between a thread row and its first branch row.
 *
 *  0 in card modes on purpose: when a thread AND its first branch are both
 *  highlighted, any gap shows as a slot of un-filled background cutting the
 *  selection in two. Branch rows are already full-row-width (they carry the
 *  indent in their own padding), so flush stacking reads as one block. */
export function branchBlockGap(g: RowGeom): number {
  return g.isCard ? 0 : 1;
}

const DESKTOP_ROW_GEOM: RowGeom = rowGeom('rounded-inset', true);
const PHONE_ROW_GEOM: RowGeom = rowGeom('rounded-inset');

/** The sidebar's row geometry: the phone drawer's (also a narrow window's overlay), or the desktop's. */
export function sidebarRowGeom(phoneDrawer: boolean): RowGeom {
  return phoneDrawer ? PHONE_ROW_GEOM : DESKTOP_ROW_GEOM;
}
