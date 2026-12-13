import { describe, expect, it } from 'vitest';
import {
  LEGACY_ALIAS, TOKEN_LITERAL_FALLBACK, cssSource, declarationHits, findingsOf, hoverGated, inState, nameOf, ownState,
  ratchetReport, readBaseline, readSource, sourceFiles, textHits, tokenCurves, typedCurves,
} from './designScans.shared.js';

/**
 * Design rules that a stylesheet can break, as scans over every .css file in
 * src/ (vendored blocks and comments left out). Each scan states one clause
 * of DESIGN.md or docs/design/ (`rule`), finds where a file breaks it (`find`),
 * says what to write instead (`fix`), and proves itself on a `bad` and a
 * `good` sample. CSS strings and inline styles in .ts/.tsx:
 * designScans.tsx.test.js.
 *
 * Where today's code already breaks a rule, designScans.baseline.json holds
 * the count per file under the scan's `key` ("css" section). The counts only
 * shrink: a file above its count fails with the place and the fix, and a file
 * below it, or gone, fails until the entry is lowered or deleted. A scan with
 * no entry allows nothing.
 */

const PX_LITERAL = /^[\d.]+px$/;
const withoutVars = (value) => value.replace(/var\([^()]*\)/g, '');
const DISABLED = /:disabled\b|\[aria-disabled=.?true.?\]|\[data-disabled=.?true.?\]/;
// A state the user puts a control in by pointing, pressing, focusing or picking.
const INTERACTION = /:hover\b|:active\b|:focus\b|:focus-visible\b|\[aria-(?:selected|current|pressed|checked)|\.is-(?:active|selected)\b|\[data-(?:active|selected)\b/;
const COLOUR_ONLY = /^(?:color|background|background-color|background-image|border|border-color|border-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?-color|outline|outline-color|box-shadow|fill|stroke|text-decoration-color|opacity|transition|cursor|--[\w-]+)$/;
const LAYOUT = /(?:^|[\s,])(?:width|height|min-width|max-width|min-height|max-height|top|right|bottom|left|inset[\w-]*|padding[\w-]*|margin[\w-]*|gap|grid-template-\w+|font-size|line-height|flex-basis)\b/;
// A state that stays until the user acts or nothing happens: a word of a class, an attribute or its value.
const RESTING_STATE = /(?<![a-z\d])(?:unread|unseen|new|done|completed?|ok|success|ready|connected|online|synced|idle|verified)(?![a-z\d])/i;

/** The first time value of each comma-separated part of a transition or animation shorthand: its duration. */
function durations(value) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= value.length; i++) {
    if (value[i] === '(') depth++;
    else if (value[i] === ')') depth--;
    else if (i === value.length || (value[i] === ',' && depth === 0)) {
      parts.push(value.slice(start, i));
      start = i + 1;
    }
  }
  return parts.map((part) => part.match(/(?:^|\s)(var\(--[\w-]+\)|calc\([^;]*?\)|-?\d*\.?\d+m?s)(?=\s|$)/)?.[1]).filter(Boolean);
}

const SCANS = [
  {
    key: 'MO-11 transition all',
    id: 'MO-11',
    rule: 'No `transition: all`: it animates layout properties and whatever is added later.',
    fix: 'name the properties, e.g. `transition: background var(--t-quick) var(--t-ease), color var(--t-quick) var(--t-ease)`.',
    find: (file) => declarationHits(file, ({ prop, value }) => /^transition(-property)?$/.test(prop) && /(?:^|,\s*)all\b/.test(value)),
    bad: ['.x { transition: all var(--t-soft); }', '.x { transition-property: color, all; }'],
    good: ['.x { transition: color var(--t-soft) var(--t-ease); }'],
  },
  {
    key: 'MO-11 layout transition',
    id: 'MO-11',
    rule: 'Transitions animate transform, opacity and colour, never a layout property (width, height, max-height, padding, margin, inset, grid tracks).',
    fix: 'commit the layout in the click’s commit, then move it with transform or clip-path, or tween `height` with motion on one small subtree (motion.md MO-11).',
    find: (file) => declarationHits(file, ({ prop, value }) => /^transition(-property)?$/.test(prop) && LAYOUT.test(withoutVars(value))),
    bad: ['.x { transition: max-height var(--t-enter) var(--t-ease); }', '.x { transition: opacity var(--t-soft), padding-top var(--t-collapse); }'],
    good: ['.x { transition: transform var(--t-enter) var(--t-ease), opacity var(--t-soft); }', '.x { transition: color var(--row-height-time); }'],
  },
  {
    key: 'MO-11 live blur',
    id: 'MO-11',
    rule: 'No live blur: `filter` and `backdrop-filter` are never transitioned or keyframed.',
    fix: 'fade a layer’s opacity instead; a blur that stays still is fine.',
    find: (file) => [
      ...declarationHits(file, ({ prop, value }) => /^transition(-property)?$/.test(prop) && /(?:^|[\s,])(?:backdrop-)?filter\b/.test(value)),
      ...file.keyframes.filter(({ body }) => /(?:^|[;{\s])(?:backdrop-)?filter\s*:/.test(body)).map(({ at, name }) => file.hit(at, `@keyframes ${name} animates filter`)),
    ],
    bad: ['.x { transition: backdrop-filter var(--t-soft); }', '@keyframes haze { from { filter: blur(6px); } to { filter: none; } }'],
    good: ['.x { backdrop-filter: blur(12px); transition: opacity var(--t-soft); }', '@keyframes fade { from { opacity: 0; } }'],
  },
  {
    key: 'MO-17 dim with filter',
    id: 'MO-17',
    rule: 'Dim with a layer of its own, not `filter` (brightness, opacity, grayscale, saturate, contrast): a filter repaints the text under it.',
    fix: 'put a pseudo-element or sibling layer over the surface and set its opacity, as the unfocused pane does.',
    find: (file) => declarationHits(file, ({ prop, value }) => prop === 'filter' && /brightness|opacity|grayscale|saturate|contrast/.test(value)),
    bad: ['.pane[data-dim] { filter: brightness(0.92); }'],
    good: ['.pane[data-dim]::after { opacity: 0.08; background: var(--term-fg); }', '.x { filter: drop-shadow(0 1px 0 var(--term-line)); }'],
  },
  {
    key: 'MO-13 loop token',
    id: 'MO-13',
    rule: 'A loop runs on a loop token: `infinite` animations take `var(--t-loop-fast)` (1s), `var(--t-loop)` (1.4s) or `var(--t-loop-slow)` (2.4s).',
    fix: 'write e.g. `animation: tspin var(--t-loop-fast) linear infinite`.',
    find: (file) => file.rules.flatMap((rule) => {
      const text = (prop) => rule.declarations.filter((declaration) => declaration.prop === prop).map(({ value }) => value).join(' ');
      const loops = /\binfinite\b/.test(`${text('animation')} ${text('animation-iteration-count')}`);
      const timed = /var\(--t-loop/.test(`${text('animation')} ${text('animation-duration')}`);
      const at = rule.declarations.find(({ prop }) => /^animation/.test(prop));
      return loops && !timed && at ? [file.hit(at.at, `${at.prop}: ${at.value}`)] : [];
    }),
    bad: ['.spin { animation: turn 1s linear infinite; }', '.spin { animation-name: turn; animation-duration: 900ms; animation-iteration-count: infinite; }'],
    good: ['.spin { animation: turn var(--t-loop-fast) linear infinite; }', '.in { animation: fadeIn var(--t-enter) var(--t-ease) both; }'],
  },
  {
    key: 'MO-13 loop animates paint',
    id: 'MO-13',
    rule: 'A loop animates only opacity or transform (the Map’s feeding-edge dashes are the one exception): anything else repaints every frame, forever.',
    fix: 'rebuild the loop from opacity and transform (translate, scale, rotate) on a layer of its own.',
    find: (file, { frames }) => declarationHits(file, ({ prop, value }) => prop === 'animation' && value.split(/,(?![^()]*\))/)
      .filter((part) => /\binfinite\b/.test(part))
      .some((part) => {
        const name = part.trim().split(' ').find((word) => word !== 'map-edge-flow' && (file.keyframes.some((frame) => frame.name === word) || frames.has(word)));
        const body = file.keyframes.find((frame) => frame.name === name)?.body ?? frames.get(name) ?? '';
        return [...body.matchAll(/(?:^|[;{])\s*([a-z-]+)\s*:/g)].some(([, animated]) => !/^(?:opacity|transform|translate|scale|rotate|animation-timing-function)$/.test(animated));
      })),
    bad: ['@keyframes glow { 50% { box-shadow: 0 0 8px var(--term-run); } }\n.live { animation: glow var(--t-loop-slow) ease-in-out infinite; }'],
    good: [
      '@keyframes breathe { 50% { opacity: 0.4; transform: scale(0.9); } }\n.live { animation: breathe var(--t-loop) ease-in-out infinite; }',
      '@keyframes tint { to { background: var(--term-alt); } }\n.once { animation: tint var(--t-slow) both; }',
    ],
  },
  {
    key: 'MO-13 loop on a resting state',
    id: 'MO-13',
    rule: 'A loop marks work in flight: an element in a resting state (unread, new, done, ok, ready, connected, synced, idle, verified) never runs an infinite animation. Its dot, count or colour is the signal (UX-AT-04).',
    fix: 'drop the animation and show the state still; keep loops for running, streaming, waiting and loading.',
    find: (file) => file.rules.flatMap((rule) => {
      const loop = rule.declarations.find(({ prop, value }) => /^animation(?:-iteration-count)?$/.test(prop) && /\binfinite\b/.test(value));
      return loop ? rule.selectors.filter((selector) => RESTING_STATE.test(selector)).map((selector) => file.hit(loop.at, selector)) : [];
    }),
    bad: [
      '.map-card__unread-dot::after { animation: glow var(--t-loop-slow) ease-in-out infinite; }',
      ".dot[data-tone='ok'] { animation-name: blink; animation-iteration-count: infinite; }",
      '.badge--new, .row { animation: pulse var(--t-loop) infinite; }',
    ],
    good: [
      ".sched-status-dot[data-tone='active'] { animation: pulse var(--t-loop) ease-in-out infinite; }",
      '.map-card__unread-dot { background: var(--term-digest); }',
      '.row--done { animation: fadeIn var(--t-enter) var(--t-ease) both; }',
      '.newsletter-spinner { animation: tspin var(--t-loop-fast) linear infinite; }',
    ],
  },
  {
    key: 'MO-14 reduced motion for both triggers',
    id: 'MO-14',
    rule: 'A reduced end state that differs is written for both triggers: a rule under `@media (prefers-reduced-motion: reduce)` that sets more than `animation`/`transition: none` has the same selector under `:root[data-reduce-motion=\'on\']` in its file.',
    fix: 'add `:root[data-reduce-motion=\'on\'] <selector> { …same declarations… }` beside the media query (homeCards.css, DrawerShell.css), or drop the rule when the catch-all in index.css already gives that end state.',
    find: (file) => {
      const app = file.rules.filter(({ head }) => /data-reduce-motion/.test(head)).map(({ head }) => head).join(' , ');
      return file.rules
        .filter(({ conditions }) => conditions.some((condition) => /prefers-reduced-motion:\s*reduce/.test(condition)))
        .filter(({ selectors }) => !selectors.every((selector) => /^\*(?:::(?:before|after))?$/.test(selector)))
        .filter(({ declarations }) => declarations.some(({ prop, value }) => !(/^(?:animation|transition)(?:-[\w-]+)?$/.test(prop) && /^none\b/.test(value))))
        .filter(({ selectors }) => !selectors.every((selector) => app.includes(selector)))
        .map(({ at, head }) => file.hit(at, `@media (prefers-reduced-motion: reduce) { ${head} }`));
    },
    bad: ['@media (prefers-reduced-motion: reduce) { .card:hover { transform: none; } }'],
    good: [
      '@media (prefers-reduced-motion: reduce) { .card:hover { transform: none; } }\n:root[data-reduce-motion=\'on\'] .card:hover { transform: none; }',
      '@media (prefers-reduced-motion: reduce) { .spin { animation: none; } }',
      '@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: 0.01ms !important; } }',
    ],
  },
  {
    key: 'ST-02 :active inside the hover gate',
    id: 'ST-02',
    rule: '`:active` sits outside `@media (hover: hover)`, so a tap shows its press.',
    fix: 'move the `:active` rule out of the media query; only `:hover` belongs inside it.',
    find: (file) => file.rules.filter(({ conditions, selectors }) => hoverGated(conditions) && selectors.some((selector) => inState(selector, /:active\b/)))
      .map(({ at, head }) => file.hit(at, head)),
    bad: ['@media (hover: hover) { .row:hover, .row:active { background: var(--term-hover-bg, var(--term-alt)); } }'],
    good: ['@media (hover: hover) { .row:hover { background: var(--term-alt); } }\n.row:active { background: var(--term-alt); }', '@media (hover: hover) { .row:not(:active):hover { color: var(--term-fg); } }'],
  },
  {
    key: 'ST-06 press changes only colour',
    id: 'ST-06',
    rule: 'A press changes only the fill and ink: an `:active` rule sets colour properties (and transition or cursor), never transform, size or spacing.',
    fix: 'drop the property, or press with the fill: `background: color-mix(in srgb, var(--term-hover-bg, var(--term-alt)) 90%, var(--term-fg))`.',
    find: (file) => declarationHits(file, ({ prop }, { selectors }) => selectors.some((selector) => /:active\b/.test(ownState(selector))) && !COLOUR_ONLY.test(prop)),
    bad: ['.btn:active { transform: scale(0.97); }', '.chip:active { padding: 0 7px; background: var(--term-alt); }'],
    good: ['.btn:active { background: var(--term-alt); color: var(--term-fg); }', '.row:has(.btn:active) .lead { transform: none; }'],
  },
  {
    key: 'ST-07 focus ring offset',
    id: 'ST-07',
    rule: 'The focus ring sits at `outline-offset: 1px` on a standalone control and `-2px` on a row, tab or list item; no other offset.',
    fix: 'use `1px` (buttons, chips, cards, links) or `-2px` (rows and items inside lists, menus, tab strips, scrollers).',
    find: (file) => file.rules.filter(({ declarations }) => declarations.some(({ prop, value }) => prop === 'outline' && /var\(--focus-ring\)/.test(value)))
      .flatMap(({ declarations }) => declarations.filter(({ prop, value }) => prop === 'outline-offset' && !/^(?:1px|-2px)$/.test(value)))
      .map(({ at, prop, value }) => file.hit(at, `${prop}: ${value}`)),
    bad: ['.card:focus-visible { outline: var(--focus-ring); outline-offset: 3px; }'],
    good: ['.card:focus-visible { outline: var(--focus-ring); outline-offset: 1px; }', '.row:focus-visible { outline: var(--focus-ring); outline-offset: -2px; }', '.hit { outline: 1px dashed var(--term-line); outline-offset: 4px; }'],
  },
  {
    key: 'ST-09 row lit by :focus-within',
    id: 'ST-09',
    rule: 'A row or card lights for `:focus-visible` (or `:has(:focus-visible)`), never `:focus-within`, which keeps a clicked row lit after the pointer leaves.',
    fix: 'write `.row:focus-visible, .row:has(:focus-visible) { background: … }` and draw the inset ring (ST-07).',
    // The composer frame is a field group, not a row (states.md ST-09).
    find: (file) => declarationHits(file, ({ prop }, { selectors }) => /^background(-color)?$/.test(prop)
      && selectors.some((selector) => inState(selector, /:focus-within\b/) && !/^\.terminal-composer:focus-within$/.test(selector))),
    bad: ['.note:focus-within { background: var(--term-hover-bg); }'],
    good: ['.note:focus-visible, .note:has(:focus-visible) { background: var(--term-hover-bg); }', '.terminal-composer:focus-within { background: var(--term-surface); }', '.field:focus-within { border-color: var(--term-accent); }'],
  },
  {
    key: 'ST-11 disabled look',
    id: 'ST-11',
    rule: 'A disabled control is `opacity: 0.5; cursor: not-allowed` (a primary button keeps opacity 1): no other opacity, and never `cursor: default` or `pointer`.',
    fix: 'use `opacity: 0.5` (or `1` with the --term-alt2 fill and --term-muted ink of a disabled primary) and `cursor: not-allowed`; `cursor: progress` while busy.',
    find: (file) => declarationHits(file, ({ prop, value }, { selectors }) => selectors.some((selector) => inState(selector, DISABLED))
      && ((prop === 'opacity' && !/^(?:0?\.5|1)$/.test(value)) || (prop === 'cursor' && /^(?:default|pointer)\b/.test(value)))),
    bad: ['.btn:disabled { opacity: 0.6; }', '.entry[aria-disabled=true] { cursor: default; }'],
    good: ['.btn:disabled { opacity: 0.5; cursor: not-allowed; }', '.btn:not(:disabled) { cursor: pointer; opacity: 0.8; }'],
  },
  {
    key: 'ST-22 cursor',
    id: 'ST-22',
    rule: 'A busy control shows `cursor: progress`, never `wait`; `cursor: help` belongs to InfoTip alone.',
    fix: 'use `progress` while the action runs; for an explanation, wrap the element in <InfoTip> or <HoverTip> instead of a help cursor.',
    find: (file) => declarationHits(file, ({ prop, value }) => prop === 'cursor' && (/^wait\b/.test(value) || (/^help\b/.test(value) && file.name !== 'components/ui/InfoTip.css'))),
    bad: ['.row[aria-busy="true"] { cursor: wait; }', '.conf { cursor: help; }'],
    good: ['.row[aria-busy="true"] { cursor: progress; }', '.row { cursor: pointer; }'],
  },
  {
    key: 'ST-23 state changes weight or size',
    id: 'ST-23',
    rule: 'A state (hover, pressed, focused, selected, current) never changes `font-weight`, `font-size` or `letter-spacing`: the text would shift.',
    fix: 'show the state by colour, a fill or a bar.',
    find: (file) => declarationHits(file, ({ prop }, { selectors }) => /^(?:font-weight|font-size|letter-spacing)$/.test(prop)
      && selectors.some((selector) => INTERACTION.test(ownState(selector).split(/[\s>+~]+/).pop() ?? ''))),
    bad: ['.tab[aria-selected="true"] { font-weight: 600; }', '.link:hover { letter-spacing: 0.01em; }'],
    good: ['.tab[aria-selected="true"] { color: var(--term-fg); }', '.item[data-state="done"] .label { font-weight: 500; }', '.tabs:has([aria-selected]) .title { font-size: var(--fs-lg); }'],
  },
  {
    key: 'TK-01 literal token fallback',
    id: 'TK-01',
    rule: 'Palette, type, motion and font tokens are written bare: no literal fallback such as `var(--t-slow, 600ms)` or `var(--term-danger, #a8261a)`.',
    fix: 'write the bare token; inside the shell it always resolves, so the literal only hides a typo. Layout hooks (--term-pane-*, --term-sidebar-* …) and your own component properties keep fallbacks.',
    find: (file) => textHits(file, TOKEN_LITERAL_FALLBACK),
    bad: ['.x { transition: color var(--t-quick, 60ms); }', '.x { color: var(--term-danger, #a8261a); }'],
    good: ['.x { background: var(--term-hover-bg, var(--term-alt)); }', '.x { width: var(--term-pane-min, 320px); height: var(--row-height, 28px); }', '.x { color: var(--term-danger); }'],
  },
  {
    key: 'TK-02 legacy alias',
    id: 'TK-02',
    rule: 'Colour goes through a role, `var(--term-*)` or `--sel-bar-*`: no legacy alias (--fg, --surface, --line, --accent, --danger, --ok, --app-bg …) and no `var(--color-*)` @theme name.',
    fix: 'take the role from cssVarsFor() in components/terminal/tokens.ts, e.g. --fg → --term-fg, --line → --term-line, --surface → --term-surface.',
    find: (file) => declarationHits(file, ({ value }) => { LEGACY_ALIAS.lastIndex = 0; return LEGACY_ALIAS.test(value); }),
    bad: ['.x { color: var(--fg-muted); }', '.x { border: 1px solid var(--term-line, var(--line)); }', '.x { background: var(--color-surface); }'],
    good: ['.x { color: var(--term-mid); border-color: var(--term-line-s); }', '@theme { --color-surface: var(--surface); }'],
  },
  {
    key: 'TK-10 font-size literal',
    id: 'TK-10',
    rule: 'Chrome text sizes go through the type scale, `--fs-2xs` (9px) to `--fs-3xl` (18px), never a px literal and never a size between two steps.',
    fix: 'write a token, e.g. `font-size: var(--fs-sm)` 11px, `var(--fs-md)` 12px, `var(--fs-lg)` 13px (index.css :root).',
    find: (file) => declarationHits(file, ({ prop, value }) => prop === 'font-size' && PX_LITERAL.test(value)),
    bad: ['.label { font-size: 11px; }'],
    good: ['.label { font-size: var(--fs-sm); }', '.prose th { font-size: 0.92em; }'],
  },
  {
    key: 'TK-20 radius literal',
    id: 'TK-20',
    rule: 'Corners round only through the pref’s tokens: `--ui-radius`, `--ui-radius-sm`, `--ui-radius-lg`, `--ui-radius-pill`, or `--term-composer-radius` for the composer family.',
    fix: 'write the token for the surface: --ui-radius cards and buttons, -sm rows, inputs and badges, -lg hover cards, -pill dots and avatars.',
    find: (file) => declarationHits(file, ({ prop, value }) => /^border(?:-\w+-\w+)?-radius$/.test(prop) && /[1-9]/.test(withoutVars(value))),
    bad: ['.dot { border-radius: 50%; }', '.card { border-radius: calc(var(--ui-radius) + 2px); }'],
    good: ['.dot { border-radius: var(--ui-radius-pill); }', '.card { border-radius: var(--ui-radius) var(--ui-radius) 0 0; }'],
  },
  {
    key: 'TK-24 shadow literal',
    id: 'TK-24',
    rule: 'A shadow comes from its elevation token, never a literal colour.',
    fix: 'use --term-float-shadow (floating), --ui-popover-shadow (menus), --ui-tooltip-shadow, --sel-bar-shadow (dark bars) or --term-composer-shadow-muted (a card on hover); in flow, no shadow.',
    // The landing page keeps its own fixed palette (tokens.md TK-02).
    find: (file) => (file.name === 'components/LandingPage.css' ? [] : declarationHits(file, ({ prop, value }) => prop === 'box-shadow' && /rgba?\(|#[0-9a-f]{3,8}\b/i.test(value))),
    bad: ['.card { box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1); }'],
    good: ['.card { box-shadow: var(--term-float-shadow); }', '.field:focus { box-shadow: 0 0 0 2px var(--term-accent-f); }'],
  },
  {
    key: 'TK-26 z-index literal',
    id: 'TK-26',
    rule: 'A z-index of 7 or more is a rung of the ladder (`--z-*` in index.css :root); literals 1 to 6 only order siblings inside one component.',
    fix: 'write the rung, e.g. `z-index: var(--z-pane-overlay)` or `var(--z-popover)`.',
    find: (file) => declarationHits(file, ({ prop, value }) => prop === 'z-index' && /^\d+$/.test(value) && Number(value) >= 7),
    bad: ['.menu { z-index: 1000; }'],
    good: ['.menu { z-index: var(--z-popover); }', '.above { z-index: 2; }'],
  },
  {
    key: 'TK-29 duration literal',
    id: 'TK-29',
    rule: 'No duration is retyped: a transition or animation takes its time from `--t-quick` … `--t-slow` or a loop token.',
    fix: 'pick the token by what moves (index.css :root): --t-quick 60ms hovers, --t-soft 100ms state, --t-brief 120ms menus, --t-enter 180ms, --t-exit 110ms, --t-move 220ms, --t-collapse 160ms.',
    find: (file) => declarationHits(file, ({ prop, value }) => /^(?:transition|animation)(?:-duration)?$/.test(prop)
      && durations(value).some((time) => /^-?\d*\.?\d+m?s$/.test(time) && parseFloat(time) > 0.01)),
    bad: ['.x { transition: opacity 150ms ease; }', '.x { animation: pop var(--t-enter) both, glow 2s linear; }', '.x { transition-duration: 0.2s; }'],
    good: ['.x { transition: opacity var(--t-soft) var(--t-ease); }', '.x { animation: fadeIn var(--t-enter) var(--t-ease) 200ms both; }', '* { transition-duration: 0.01ms !important; }', '.x { transition-duration: 0s; }'],
  },
  {
    key: 'TK-30 curve outside the tokens',
    id: 'TK-30',
    rule: 'No new easing curve and no overshoot: a `cubic-bezier()` is one that motion/tokens.ts names (EASE.out, EASE.drawer, EASE.inOut, EASE.term = `--t-ease`).',
    fix: 'use `var(--t-ease)` for a state change, EASE.out `cubic-bezier(0.23, 1, 0.32, 1)` for an entrance, EASE.drawer `cubic-bezier(0.32, 0.72, 0, 1)` for a panel; a new curve is named in motion/tokens.ts first.',
    find: (file, { curves }) => declarationHits(file, ({ value }) => typedCurves(value).some((curve) => !curves.has(curve))),
    bad: ['.x { transition: transform var(--t-enter) cubic-bezier(.34, 1.56, .64, 1); }'],
    good: ['.x { transition: transform var(--t-enter) cubic-bezier(.23, 1, .32, 1); }', '.x { transition: color var(--t-quick) var(--t-ease); }'],
  },
  {
    key: 'TR-38 palette change animates',
    id: 'TR-38',
    rule: 'A palette or accent change is a one-frame cut: no rule keyed on `data-terminal-palette` carries a transition or an animation.',
    fix: 'set the colours only; the 60–100ms colour fades that states already carry run along with the switch.',
    find: (file) => file.rules.filter(({ head, declarations }) => /data-terminal-palette/.test(head) && declarations.some(({ prop }) => /^(?:transition|animation)/.test(prop)))
      .map(({ at, head }) => file.hit(at, head)),
    bad: [":root[data-terminal-palette='slate'] .terminal-shell { transition: background var(--t-decay); }"],
    good: [":root[data-terminal-palette='slate'] { --term-bg: #1c1f24; }"],
  },
];

const baseline = readBaseline('css');

describe('design rules in stylesheets', () => {
  const sources = sourceFiles((name) => name.endsWith('.css')).flatMap((path) => {
    const text = readSource(path);
    return text === null ? [] : [cssSource(nameOf(path), text)];
  });
  // What a scan needs beyond its own file: the curves motion/tokens.ts names, and every stylesheet's @keyframes.
  const context = { curves: tokenCurves(), frames: new Map(sources.flatMap(({ keyframes }) => keyframes.map(({ name, body }) => [name, body]))) };

  for (const scan of SCANS) {
    it(`${scan.key}: ${scan.rule}`, () => {
      const report = ratchetReport(scan, findingsOf(scan, sources, context), baseline[scan.key]);
      if (report) throw new Error(report);
    });

    it(`${scan.key}: the scan flags its bad samples and passes its good ones`, () => {
      for (const sample of scan.bad) expect(scan.find(cssSource('sample.css', sample), context), sample).not.toEqual([]);
      for (const sample of scan.good) expect(scan.find(cssSource('sample.css', sample), context), sample).toEqual([]);
    });
  }

  it('keeps no baseline for a scan that is gone', () => {
    expect(Object.keys(baseline).filter((key) => !SCANS.some((scan) => scan.key === key))).toEqual([]);
  });

  it('reports a file above its count with the place and the fix, and one below it or gone as an entry to lower', () => {
    const scan = { key: 'X-01 sample', id: 'X-01', rule: 'No sample.', fix: 'write the token.' };
    const found = { 'a.css': [{ line: 3, text: 'x: 1' }, { line: 9, text: 'x: 2' }], 'new.css': [{ line: 1, text: 'x: 3' }], 'same.css': [{ line: 2, text: 'x: 4' }] };
    expect(ratchetReport(scan, found, { 'a.css': 1, 'same.css': 1, 'lower.css': 2 })).toBe([
      'X-01: No sample.',
      '  a.css has 2, its baseline allows 1; one of these is new:',
      '    a.css:3  x: 1',
      '    a.css:9  x: 2',
      '    new.css:1  x: 3',
      '  Fix: write the token.',
      'X-01: fewer violations than designScans.baseline.json lists under "X-01 sample" (the list only shrinks):',
      '  lower.css has 0, its baseline says 2: delete the entry.',
    ].join('\n'));
    expect(ratchetReport(scan, { 'same.css': found['same.css'] }, { 'same.css': 1 })).toBe('');
  });
});
