import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The desktop's type decisions of owner 2026-12-23, and the phone values they
// must leave alone. jsdom applies no stylesheet, so these read the sheets.
const here = dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(join(here, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const index = read('index.css');
const mobile = read('components/terminal/mobile.css');
const companion = read('components/terminal/companion/companion.css');

const PHONE = '@media (max-width: 700px), (pointer: coarse) and (max-height: 500px)';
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
      if (!body.includes('{')) found.push({ selector: open.head.replace(/\s+/g, ' '), body: body.replace(/\s+/g, ' ').trim(), media: stack.map((s) => s.head).join(' '), at: open.at });
      start = i + 1;
    } else if (css[i] === ';' && stack.length === 0) start = i + 1;
  }
  return found;
}
const find = (css, selector, media) => rules(css).filter((rule) => rule.selector === selector && (media === undefined || rule.media === media));
const only = (css, selector, media) => {
  const hits = find(css, selector, media);
  expect(hits, `${selector} in ${media ?? 'any block'}`).toHaveLength(1);
  return hits[0];
};

describe('the desktop type scale', () => {
  it('reads its four small steps at 13px and keeps the steps above them', () => {
    const root = rules(index).find((rule) => rule.selector === ':root' && rule.body.includes('--fs-md:'));
    const step = (name) => root.body.match(new RegExp(`--fs-${name}:\\s*([^;]+);`))[1];
    expect(['2xs', 'xs', 'sm', 'md'].map(step)).toEqual(['13px', '13px', '13px', '13px']);
    expect(['lg', 'xl', '2xl'].map(step)).toEqual(['13px', '14px', '16px']);
  });

  it('leaves the phone its 12px small steps, under the preset and drawer rules that step them', () => {
    // html:root outranks index.css's :root whatever the load order, and comes
    // before the 'l' preset (same specificity), which sets its own --fs-md.
    const pin = only(mobile, 'html:root', PHONE);
    expect(pin.body).toBe('--fs-2xs: 12px; --fs-xs: 12px; --fs-sm: 12px; --fs-md: 12px;');
    const large = only(mobile, "html[data-phone-text='l']", PHONE);
    expect(large.at).toBeGreaterThan(pin.at);
    expect(large.body).toContain('--fs-2xs: 12px; --fs-xs: 12px; --fs-sm: 12px; --fs-md: 13px;');
    // Nothing outside the phone layout restates a small step.
    const elsewhere = [...rules(index), ...rules(mobile), ...rules(companion)]
      .filter((rule) => /--fs-(2xs|xs|sm|md):/.test(rule.body) && rule.media !== PHONE && rule.selector !== ':root');
    expect(elsewhere.map((rule) => rule.selector)).toEqual([]);
  });
});

describe('a title', () => {
  it('sets a pane caption’s title at 14px semibold on the desktop and leaves it the caption’s on a phone', () => {
    expect(only(index, '.pane-caption__title').body).toBe('font-size: var(--fs-xl); font-weight: 600;');
    expect(only(mobile, '.pane-caption .pane-caption__title', PHONE).body).toBe('font-size: inherit; font-weight: inherit;');
  });

  it('sets the Michi panel’s name at 14px semibold, and the phone’s one row keeps --fs-lg', () => {
    expect(only(companion, '.companion-head__name').body).toMatch(/^font-size: var\(--fs-xl\); font-weight: 600;/);
    expect(only(companion, '.companion-head[data-compact] .companion-head__name').body).toContain('font-size: var(--fs-lg);');
  });
});

describe('small headings', () => {
  it('reads Home’s captions at --fs-xs, 500, muted: 13px on the desktop, 12px in every phone preset', () => {
    const home = read('components/terminal/content/home/michiHome.css');
    expect(only(home, '.michi-home-eyebrow, .michi-home-caption').body).toBe('color: var(--term-muted); font-size: var(--fs-xs); font-weight: 500; white-space: nowrap;');
  });

  it('reads Today’s group heading the same way', () => {
    const michi = read('components/terminal/content/michi.css');
    expect(only(michi, '.michi-section-label__text').body).toMatch(/^color: var\(--term-muted\); font-size: var\(--fs-xs\); font-weight: 500;/);
  });
});

describe('boxes that hold the small text', () => {
  it('gives a 14px pill the room 13px text needs, and the phone its 14px', () => {
    // --fs-2xs is 13px on the desktop and 12px in every phone scope: text and 2px.
    expect(only(companion, '.companion-tab__count').body).toContain('line-height: calc(var(--fs-2xs) + 2px);');
    const badge = only(companion, '.companion-topbar-btn__badge').body;
    expect(badge).toContain('--badge: calc(var(--fs-2xs) + 2px);');
    expect(badge).toContain('height: var(--badge);');
    expect(only(read('components/terminal/content/page/michiPage.css'), '.michi-doc-edited').body).toContain('line-height: calc(var(--fs-2xs) + 2px);');
    // --fs-md differs between phone presets, so this one is pinned by name.
    expect(only(read('components/terminal/content/michi.css'), '.michi-app-badge').body).toContain('line-height: 15px;');
    expect(only(mobile, 'html .michi-app-badge', PHONE).body).toBe('line-height: 14px;');
  });
});
