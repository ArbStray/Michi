import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SRC, nameOf, sourceFiles } from './designScans.shared.js';

// Owner 2026-12-23: the desktop's small headings are sentence case with no
// tracking, 13px, 500, --term-muted; the phone layout keeps the caps it had.
// jsdom applies no stylesheet, so these read the sheets and the sources.
const strip = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const PHONE = '@media (max-width: 700px), (pointer: coarse) and (max-height: 500px)';
const CAPS = /text-transform:\s*uppercase|var\(\s*--ls-caps(?:-wide)?\s*[,)]/;
const INLINE_CAPS = /textTransform:\s*['"]uppercase['"]|text-transform:\s*uppercase|var\(--ls-caps(?:-wide)?[,)]/g;
const LANDING = /^components\/LandingPage/;

/** Every innermost rule of a sheet, with the at-rule it sits in. */
function rules(css) {
  const found = [];
  const stack = [];
  let start = 0;
  for (let i = 0; i < css.length; i += 1) {
    if (css[i] === '{') { stack.push({ head: css.slice(start, i).trim(), at: i }); start = i + 1; }
    else if (css[i] === '}') {
      const open = stack.pop();
      const body = css.slice(open.at + 1, i);
      if (!body.includes('{')) found.push({ selector: open.head.replace(/\s+/g, ' '), body: body.replace(/\s+/g, ' ').trim(), media: stack.map((s) => s.head.replace(/\s+/g, ' ')).join(' ') });
      start = i + 1;
    } else if (css[i] === ';' && stack.length === 0) start = i + 1;
  }
  return found;
}
const sheets = sourceFiles((name) => name.endsWith('.css')).map((path) => ({ name: nameOf(path), css: strip(readFileSync(path, 'utf8')) }));
const scripts = sourceFiles((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)).map((path) => ({ name: nameOf(path), text: readFileSync(path, 'utf8') }));
const sheet = (name) => sheets.find((entry) => entry.name === name).css;

/** The rules that still set caps or caps tracking outside the phone layout and the landing page, each with why. */
const KEPT_RULES = {
  // (b) Data, not a label: a page's file type, set as a mono code tag.
  'components/terminal/pageview/pageEntries.css .pg-kind': 'the Pages picker’s file-type tag (HTML, MARKDOWN, IMAGE…)',
  'components/terminal/pageview/pageview.css .pv-kind': 'the same file-type tag in a page view’s header',
  'components/terminal/spaces/spaces.css .page-pane-tag': 'the same tag (PAGE) in a page pane’s header',
  // Drawn only by the phone layout’s own components, which keep their look.
  'components/terminal/pages/Settings.css .settings-phone__heading': 'PhoneSettingsMenu, the phone’s Settings list',
  'components/terminal/pages/WorkspacesPhone.css .ws-phone__section': 'PhoneWorkspaces, the phone’s Workspaces page',
};
/** The same for inline styles and style strings in .tsx: file, how many, why. */
const KEPT_INLINE = {
  // (b) A file-type tile (md, pdf, png…) on a filled colour: data.
  'components/terminal/manage/ContextList.tsx': [1, 'the artifact row’s file-type tile'],
};

/** What the phone layout restores, by the value each heading had. */
const TRACKED = {
  'var(--ls-caps-wide)': [
    '.michi-section-label__text', '.michi-db-pop__caption', '.michi-db-panel__cap', '.michi-db-col__head .michi-db-group__label',
    '.michi-doc-caption', '.michi-doc-menu__caption', '.michi-peek__caption', '.michi-cal__weekday', '.mm-picker .mm-picker__runtime',
    '.terminal-settings[data-cards] .settings-section__title', '.settings-window__heading', '.appearance-preview__title',
    '.delegation-step__label', '.area-settings__kicker', '.ui-overlay-title', '.t-plan__kicker', '.profile-sidenav h4',
    '.heatmap-card__title h3', '.profile-section__head h2', '.digest-pane__tag', '.digest-pane__kicker', '.pane-caption__digest',
    '.topbar-page-label', '.chat-tree__section-label', '.map-card__ribbon-label', '.branches-kicker', '.branches-directory__cap',
    '.space-outline__cap', '.digest-page__kicker', '.wf-run__label',
  ],
  'var(--ls-caps)': [
    '.artifacts-group__label', '.home-card__kind', '.settings-history__message h4', '.phero__k', '.gate-field-label',
    '.setup-state-chip', '.chat-tree__archived-toggle', '.digest-list__tag', '.maintenance-kicker', '.wf-run__group-title', '.wf-run__status',
    // The map's Fit button: "Fit" in the source, FIT on the phone.
    '.map-zoom-fit',
  ],
  'var(--ls-wide)': [
    '.t-inherited-divider', '.t-handoff-receipt__line', '.t-handoff-receipt__body dt', '.keys-add__label', '.pane-chooser__section',
    '.t-tag', '.files-pane__section', '.map-selection__label',
  ],
  none: ['.topbar-page-back', '.map-card__merged', '.digest-page__prompt-toggle'],
};
/** Tracked on the phone in the case it is written in: the upload progress line (uploading 1/2 · name · 40%). */
const TRACKED_AS_WRITTEN = { 'var(--ls-caps)': ['.t-upload-progress__head'] };
const WEIGHT = {
  inherit: [
    '.michi-doc-menu__caption', '.ui-overlay-title', '.t-plan__kicker', '.t-inherited-divider', '.t-handoff-receipt__line',
    '.t-handoff-receipt__body dt', '.phero__k', '.keys-add__label', '.digest-pane__kicker', '.topbar-page-label', '.map-card__ribbon-label',
    '.branches-kicker', '.branches-directory__cap', '.space-outline__cap', '.digest-page__kicker', '.digest-page__prompt-toggle',
    '.gate-field-label', '.setup-state-chip', '.chat-tree__archived-toggle', '.maintenance-kicker', '.pane-chooser__section',
  ],
  400: ['.artifacts-group__label'],
  600: ['.heatmap-card__title h3', '.profile-section__head h2', '.digest-list__tag', '.wf-run__status', '.files-pane__section'],
  700: ['.digest-pane__tag', '.pane-caption__digest'],
};
const COLOR = {
  'var(--term-fg)': ['.heatmap-card__title h3', '.profile-section__head h2'],
  'var(--term-accent-text)': ['.map-card__ribbon-label', '.branches-kicker'],
};
/** selector -> the declarations the phone block must give it. */
function expectedPhoneLook() {
  const look = new Map();
  const add = (selector, declaration) => look.set(selector, [...(look.get(selector) ?? []), declaration]);
  for (const [tracking, selectors] of Object.entries(TRACKED)) {
    for (const selector of selectors) {
      if (tracking !== 'none') add(selector, `letter-spacing: ${tracking}`);
      add(selector, 'text-transform: uppercase');
    }
  }
  for (const [tracking, selectors] of Object.entries(TRACKED_AS_WRITTEN)) for (const selector of selectors) add(selector, `letter-spacing: ${tracking}`);
  for (const [weight, selectors] of Object.entries(WEIGHT)) for (const selector of selectors) add(selector, `font-weight: ${weight}`);
  for (const [color, selectors] of Object.entries(COLOR)) for (const selector of selectors) add(selector, `color: ${color}`);
  return look;
}

/** The phone block of mobile.css: the @media under its "Small headings" comment. */
function phoneBlock() {
  const raw = readFileSync(`${SRC}/components/terminal/mobile.css`, 'utf8');
  const from = raw.indexOf('/* Small headings (owner 2026-12-23)');
  expect(from, 'the Small headings comment in mobile.css').toBeGreaterThan(-1);
  const rest = strip(raw.slice(from));
  let depth = 0;
  for (let i = rest.indexOf('{'); i < rest.length; i += 1) {
    if (rest[i] === '{') depth += 1;
    else if (rest[i] === '}' && (depth -= 1) === 0) return rules(rest.slice(0, i + 1));
  }
  throw new Error('the Small headings block of mobile.css does not close');
}

describe('small headings on the desktop', () => {
  it('sets no rule in caps or with caps tracking, outside the landing page and the listed exceptions', () => {
    const found = sheets.filter(({ name }) => !LANDING.test(name)).flatMap(({ name, css }) => rules(css)
      .filter((rule) => CAPS.test(rule.body) && !rule.media.includes(PHONE))
      .map((rule) => `${name} ${rule.selector}`));
    expect(found.sort()).toEqual(Object.keys(KEPT_RULES).sort());
  });

  it('sets no inline style or style string in caps either, outside the listed exceptions', () => {
    const found = Object.fromEntries(scripts.filter(({ name }) => !LANDING.test(name))
      .map(({ name, text }) => [name, (text.match(INLINE_CAPS) ?? []).length])
      .filter(([, count]) => count > 0));
    expect(found).toEqual(Object.fromEntries(Object.entries(KEPT_INLINE).map(([name, [count]]) => [name, count])));
  });

  it('gives the inline ones one class: 13px, 500, muted', () => {
    const own = rules(sheet('index.css')).filter((rule) => rule.selector === '.t-small-heading');
    expect(own.map((rule) => rule.body)).toEqual(['color: var(--term-muted); font-size: var(--fs-xs); font-weight: 500;']);
  });

  it('keeps both caps tracking steps defined for what still reads them', () => {
    const root = rules(sheet('index.css')).find((rule) => rule.selector === ':root' && rule.body.includes('--ls-caps:'));
    expect(root.body).toContain('--ls-caps: 0.08em; --ls-caps-wide: 0.14em;');
  });
});

describe('small headings on the phone', () => {
  it('restores the caps, tracking, weight and colour each changed heading had, in one block of mobile.css', () => {
    const block = phoneBlock();
    expect(block.length).toBeGreaterThan(0);
    const given = new Map();
    for (const rule of block) {
      expect(rule.media, rule.selector).toBe(PHONE);
      for (const selector of rule.selector.split(',').map((part) => part.trim())) {
        // html, so the rule outranks the heading's own wherever its sheet loads.
        expect(selector.startsWith('html '), selector).toBe(true);
        const name = selector.slice('html '.length);
        given.set(name, [...(given.get(name) ?? []), ...rule.body.split(';').map((part) => part.trim()).filter(Boolean)]);
      }
    }
    const sorted = (map) => Object.fromEntries([...map].sort(([a], [b]) => a.localeCompare(b)).map(([name, declarations]) => [name, [...declarations].sort()]));
    expect(sorted(given)).toEqual(sorted(expectedPhoneLook()));
  });

  it('names only classes a component or a sheet still has', () => {
    const elsewhere = [...sheets.filter(({ name }) => name !== 'components/terminal/mobile.css').map(({ css }) => css), ...scripts.map(({ text }) => text)].join('\n');
    const classes = new Set(phoneBlock().flatMap((rule) => [...rule.selector.matchAll(/\.([\w-]+)/g)].map(([, name]) => name)));
    expect([...classes].filter((name) => !new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(elsewhere))).toEqual([]);
  });
});
