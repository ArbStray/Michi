import { expect, test, type Browser, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';

// The composer toolbar's one rhythm (index.css, mobile.css, composerGlyphPx):
// every glyph draws one size, glyphs sit one gap apart, all share a centre
// line, + starts where the input's first mark does, and send sits as far from
// the right edge as from the bottom. Measured on what is drawn, not on boxes.

const STATUS = {
  runtime: 'claude', label: 'Claude', model: 'claude-opus-4-6', hasRequiredKey: true, customAgentsEnabled: false,
  capabilities: { modes: true, permissions: false, models: true, providerModels: false, reasoning: true, supportedReasoningLevels: ['low', 'medium', 'high'], ultracode: true,
    apiKeys: false, warmSessions: false, saveContext: false, spawnBranches: true },
  availableRuntimes: [{ id: 'claude', label: 'Claude', available: true }],
};

type Viewport = { width: number; height: number; phone: boolean };
const DESKTOP: Viewport = { width: 1440, height: 900, phone: false };
const PHONE: Viewport = { width: 440, height: 900, phone: true };

interface Boot { prefs?: Record<string, unknown>; twoPanes?: boolean; home?: boolean; yolo?: boolean }

async function boot(browser: Browser, baseURL: string | undefined, view: Viewport, { prefs = {}, twoPanes = false, home = false, yolo = false }: Boot = {}) {
  const context = await browser.newContext({ baseURL, viewport: { width: view.width, height: view.height },
    hasTouch: view.phone, isMobile: view.phone, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await installMockApi(page, { custom: async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/agent/models') || path.endsWith('/agent/runtime-catalog')) {
      await route.fulfill({ json: { models: [{ id: 'claude-opus-4-6', label: 'Claude Opus 4.6', serviceTiers: [{ id: 'ultrafast', name: 'Ultrafast' }] }],
        providers: [], capabilities: STATUS.capabilities, sanitizedModel: null } });
      return true;
    }
    if (/\/nodes\/[^/]+\/service-tier$/.test(path) && route.request().method() === 'PUT') {
      await route.fulfill({ json: { serviceTier: route.request().postDataJSON().serviceTier } });
      return true;
    }
    if (/\/nodes\/[^/]+\/ultracode$/.test(path) && route.request().method() === 'PUT') {
      await route.fulfill({ json: { enabled: true } });
      return true;
    }
    if (/\/nodes\/[^/]+\/permissions$/.test(path) && route.request().method() === 'PUT') {
      await route.fulfill({ json: { mode: route.request().postDataJSON().mode } });
      return true;
    }
    if (!path.endsWith('/agent/status')) return false;
    await route.fulfill({ json: STATUS });
    return true;
  } });
  await page.addInitScript(({ prefs, twoPanes, home }) => {
    localStorage.clear(); sessionStorage.clear();
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: true, ...prefs }));
    if (home) return;
    const ids = twoPanes ? ['root', 'branch'] : ['root'];
    const nodes = Object.fromEntries(ids.map((nodeId) => [nodeId, {
      nodeId, title: nodeId === 'root' ? 'Root note' : 'Branch note', kind: 'chat', chatId: null, projectId: 'w', status: 'idle', followUps: [], messagesLoaded: true,
      runtime: 'claude', model: 'claude-opus-4-6',
      messages: [{ id: `${nodeId}-q`, role: 'user', text: 'Root note', toolCalls: [], createdAt: 1 },
        { id: `${nodeId}-a`, role: 'assistant', text: 'A reply.', toolCalls: [], createdAt: 2 }],
    }]));
    localStorage.setItem('michi:v1:state', JSON.stringify({ version: 6, activeProjectId: 'w', nodes, projects: [{
      id: 'w', name: 'W', createdAt: 1, chatIds: ids, activeTreeId: 't',
      trees: [{ id: 't', rootNodeId: 'root', name: 'Root note', createdAt: 1, lastActiveAt: 2 }],
      edges: twoPanes ? [{ source: 'root', target: 'branch', kind: 'branch' }] : [],
    }] }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'w::t': ids }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'w::t': 'root' }));
  }, { prefs, twoPanes, home });
  await page.goto('/');
  if (home) {
    await page.getByRole('textbox', { name: 'Message' }).click();
    await page.keyboard.type('Check the toolbar');
    return { context, page, composer: '.home-compose .terminal-composer' };
  }
  await openThreadFromSidebar(page, 'Root note');
  // The first pane's composer (a narrow window opens two).
  const composer = '.terminal-dashboard .terminal-composer >> nth=0';
  const frame = page.locator(composer);
  const field = frame.locator('[contenteditable="true"]');
  await field.click();
  // Ultracode on puts its dot on the model's mark; a speed tier on draws the
  // bolt in the model chip, or a dot on the phone's icon-only button and on a
  // narrow pane's chip.
  await frame.locator('.composer-model-trigger').click();
  await page.getByRole('switch', { name: /Ultracode/ }).click();
  await page.getByRole('switch', { name: /^Ultrafast/ }).click();
  await expect(page.getByRole('switch', { name: /^Ultrafast/ })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await expect(frame.locator('.composer-model-badge[data-ultracode="on"]')).toBeVisible();
  await expect(frame.locator('.composer-model-trigger')).toHaveAttribute('aria-label', /Ultrafast on/);
  // The bolt in a full chip; the dot on the mark on a phone and in a narrow pane.
  await expect(frame.locator('.composer-model-trigger-tier, .composer-model-badge[data-tier]')).toBeVisible();
  if (yolo) {
    await frame.getByRole('button', { name: /^Permissions:/ }).click();
    await page.getByRole('menuitem', { name: /^YOLO\b/ }).click();
    await expect(frame.getByRole('button', { name: 'Permissions: YOLO' })).toBeVisible();
  }
  await field.click();
  await page.keyboard.type('Check the toolbar');
  await expect(frame.locator('.terminal-composer__toolbar .t-action-btn.is-outline')).toBeVisible();
  return { context, page, composer };
}

interface Control { name: string; left: number; right: number; glyphs: number[]; cy: number[]; side: 'start' | 'end' }
interface Layout { controls: Control[]; firstMark: number; plateRight: number; plateBottom: number }

/** Each toolbar control's drawn extent, relative to the composer's frame. */
const layout = (page: Page, composer: string) => page.locator(composer).evaluate((root): Layout => {
  const o = root.getBoundingClientRect();
  const toolbar = root.querySelector('.terminal-composer__toolbar')!;
  const spacer = [...toolbar.children].find((c) => (c as HTMLElement).style.flex.startsWith('1'))!;
  const spacerLeft = spacer.getBoundingClientRect().left;
  const shown = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const drawn = (svg: Element) => {
    const rs = [...svg.querySelectorAll('path, rect, circle, line, polyline, polygon, ellipse')].map((s) => s.getBoundingClientRect());
    return { l: Math.min(...rs.map((r) => r.left)), r: Math.max(...rs.map((r) => r.right)), t: Math.min(...rs.map((r) => r.top)), b: Math.max(...rs.map((r) => r.bottom)) };
  };
  const controls: Control[] = [];
  let plateRight = 0, plateBottom = 0;
  toolbar.querySelectorAll(':scope button, :scope [role="meter"]').forEach((el) => {
    if (!shown(el) || el.closest('.t-action-kbd')) return;
    const name = el.getAttribute('aria-label') ?? el.textContent ?? '';
    const side = el.getBoundingClientRect().left < spacerLeft ? 'start' : 'end';
    if (el.matches('.t-action-btn.is-primary, .t-action-btn.is-queue')) {
      const r = el.getBoundingClientRect(), s = getComputedStyle(el);
      const inset = parseFloat(s.paddingLeft) + parseFloat(s.borderLeftWidth);
      plateRight = o.right - (r.right - inset);
      plateBottom = o.bottom - (r.bottom - inset);
      controls.push({ name, left: r.left + inset - o.left, right: r.right - inset - o.left, glyphs: [], cy: [(r.top + r.bottom) / 2 - o.top], side: 'end' });
      return;
    }
    const parts: Array<{ l: number; r: number; t: number; b: number }> = [];
    const glyphs: number[] = [];
    el.querySelectorAll('svg').forEach((svg) => {
      if (!shown(svg)) return;
      const d = drawn(svg);
      parts.push(d);
      glyphs.push(Math.max(d.r - d.l, d.b - d.t));
    });
    el.querySelectorAll('.t-chip-label').forEach((label) => {
      if (!shown(label)) return;
      // The label's own box: where layout puts the words, whatever the font's metrics.
      const r = label.getBoundingClientRect();
      parts.push({ l: r.left, r: r.right, t: r.top, b: r.bottom });
    });
    if (!parts.length) return;
    controls.push({ name, side, glyphs,
      left: Math.min(...parts.map((p) => p.l)) - o.left, right: Math.max(...parts.map((p) => p.r)) - o.left,
      cy: parts.map((p) => (p.t + p.b) / 2 - o.top) });
  });
  controls.sort((a, b) => a.left - b.left);
  // The input's first mark: ›_ where it shows, else the text.
  const prompt = root.querySelector('.terminal-composer__prompt');
  const text = document.createTreeWalker(root.querySelector('.ProseMirror')!, NodeFilter.SHOW_TEXT).nextNode()!;
  const range = document.createRange();
  range.selectNodeContents(prompt && shown(prompt) ? prompt.firstChild! : text);
  return { controls, firstMark: range.getBoundingClientRect().left - o.left, plateRight, plateBottom };
});

function expectRhythm({ controls, firstMark, plateRight, plateBottom }: Layout, drawn: number, gap: number) {
  const named = (c: Control) => c.name.slice(0, 32);
  for (const c of controls) c.glyphs.forEach((glyph, i) => expect(glyph, `${named(c)} glyph ${i}`).toBeCloseTo(drawn, 0));
  // Gaps run between drawn edges. The shields are taller than wide (10 of 14
  // units), so one leaves up to 1.4px more beside it in its box.
  for (const side of ['start', 'end'] as const) {
    const row = controls.filter((c) => c.side === side);
    row.slice(1).forEach((c, i) => expect(Math.abs(c.left - row[i].right - gap), `${named(row[i])} → ${named(c)}`).toBeLessThanOrEqual(1.5));
  }
  const centres = controls.flatMap((c) => c.cy);
  expect(Math.max(...centres) - Math.min(...centres), 'one centre line').toBeLessThanOrEqual(1);
  expect(Math.abs(controls[0].left - firstMark), '+ starts at the input\'s first mark').toBeLessThanOrEqual(0.75);
  expect(Math.abs(plateRight - plateBottom), 'send as far from the right as from the bottom').toBeLessThanOrEqual(0.75);
}

test('desktop: one glyph size, one gap, + under ›_, send square in its corner', async ({ browser, baseURL }) => {
  const { context, page, composer } = await boot(browser, baseURL, DESKTOP);
  const measured = await layout(page, composer);
  // +, @, agent, permission, model, branch, dictation, send.
  expect(measured.controls.length).toBe(8);
  // The model chip's mark, its effort dial and its speed tier's bolt.
  expect(measured.controls.find((c) => c.name.startsWith('Model settings'))?.glyphs).toHaveLength(3);
  expectRhythm(measured, 12.5, 21.5);
  await context.close();
});

// Owner 2026-12-23 (mocks/michi-first): the quiet prompt, the 15px inset and the 28px chip boxes.
test('desktop: ›_ and + start 15px inside the frame, chips are 28px tall, send keeps its size and corner', async ({ browser, baseURL }) => {
  for (const home of [false, true]) {
    const { context, page, composer } = await boot(browser, baseURL, DESKTOP, { home });
    const measured = await layout(page, composer);
    expect(measured.firstMark, 'the prompt').toBeCloseTo(15, 1);
    expect(measured.controls[0].left, 'the first glyph').toBeCloseTo(15, 0);
    const look = await page.locator(composer).evaluate((root) => {
      const o = root.getBoundingClientRect();
      const prompt = getComputedStyle(root.querySelector('.terminal-composer__prompt')!);
      const field = getComputedStyle(root.querySelector('.ProseMirror')!);
      const send = root.querySelector('.t-action-btn.is-primary')!.getBoundingClientRect();
      const stroke = (selector: string) => {
        const shape = root.querySelector(`${selector} svg :is(path, line, rect, circle)`)!;
        return [getComputedStyle(shape).vectorEffect, getComputedStyle(shape).strokeWidth];
      };
      return {
        prompt: [prompt.fontFamily.split(',')[0].replace(/"/g, ''), prompt.fontSize, prompt.fontWeight, prompt.lineHeight === field.lineHeight],
        focused: prompt.color === field.color,
        boxes: [...root.querySelectorAll('.terminal-composer__toolbar :is(.t-toolbar-chip, .t-action-btn.is-outline)')]
          .map((el) => el.getBoundingClientRect().height).filter((height) => height > 0),
        tracking: [...root.querySelectorAll('.terminal-composer__toolbar .t-toolbar-chip')].map((el) => getComputedStyle(el).letterSpacing),
        send: [send.width, send.height, o.right - send.right, o.bottom - send.bottom],
        strokes: ['.composer-attach', '.composer-mention', '.composer-dictate'].map(stroke),
        // Every stroked shape of every chip and of Branch; a maker's mark is filled and has no stroke.
        thick: [...root.querySelectorAll('.terminal-composer__toolbar :is(.t-toolbar-chip, .t-action-btn.is-outline) svg :is(path, line, rect, circle, ellipse, polyline, polygon)')]
          .filter((shape) => getComputedStyle(shape).stroke !== 'none' && (getComputedStyle(shape).vectorEffect !== 'non-scaling-stroke' || getComputedStyle(shape).strokeWidth !== '1px'))
          .map((shape) => shape.closest('button')?.getAttribute('aria-label') ?? ''),
        stroked: [...new Set([...root.querySelectorAll('.terminal-composer__toolbar :is(.t-toolbar-chip, .t-action-btn.is-outline)')]
          .filter((el) => [...el.querySelectorAll('svg :is(path, line, rect, circle, ellipse, polyline, polygon)')].some((shape) => getComputedStyle(shape).stroke !== 'none'))
          .map((el) => (el.getAttribute('aria-label') ?? '').split(/[ :(]/)[0]))],
        sendStroke: getComputedStyle(root.querySelector('.t-action-btn.is-primary svg :is(path, line, polyline)')!).vectorEffect,
      };
    });
    // Mono, 13px, medium, on the draft's own line; the text colour while the composer is in use.
    expect(look.prompt).toEqual(['Geist Mono', '13px', '500', true]);
    expect(look.focused).toBe(true);
    expect(look.boxes.length).toBeGreaterThanOrEqual(5);
    expect(new Set(look.boxes)).toEqual(new Set([28]));
    expect(new Set(look.tracking)).toEqual(new Set(['normal']));
    expect(look.send).toEqual([30, 30, 15, 15]);
    // +, @ and the microphone draw a 1px line whatever their box, and so does every other chip's glyph and Branch.
    expect(look.strokes).toEqual([['non-scaling-stroke', '1px'], ['non-scaling-stroke', '1px'], ['non-scaling-stroke', '1px']]);
    expect(look.thick).toEqual([]);
    // A pane has Branch; Home has the workspace chip instead, whose folder has no label of its own.
    expect(look.stroked).toEqual(expect.arrayContaining(['Attach', 'Mention', 'Permissions', 'Model', 'Dictate', home ? '' : 'Branch']));
    // Send keeps its own, heavier arrow.
    expect(look.sendStroke).toBe('none');
    // At rest the prompt is the faint ink, not the draft's.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect.poll(() => page.locator(composer).evaluate((root) => {
      const faint = document.createElement('i');
      faint.style.color = 'var(--term-faint)';
      root.append(faint);
      const same = getComputedStyle(root.querySelector('.terminal-composer__prompt')!).color === getComputedStyle(faint).color;
      faint.remove();
      return same;
    })).toBe(true);
    await context.close();
  }
});

test('desktop: a narrow pane whose chips drop their labels keeps the rhythm', async ({ browser, baseURL }) => {
  const { context, page, composer } = await boot(browser, baseURL, { width: 760, height: 900, phone: false }, { twoPanes: true });
  await expect(page.locator(composer).locator('.composer-agent-chip')).toHaveAttribute('data-icononly', 'true');
  // The model chip is its mark alone there, never a name cut short ("Opus …").
  const model = page.locator(composer).locator('.composer-model-trigger');
  await expect(model).toHaveClass(/is-icon/);
  await expect(model.locator('.t-chip-label')).toHaveCount(0);
  expectRhythm(await layout(page, composer), 12.5, 21.5);
  await context.close();
});

test('phone: one glyph size, one gap, + under the text, at every phone text size', async ({ browser, baseURL }) => {
  for (const phoneTextSize of ['s', 'l']) {
    const { context, page, composer } = await boot(browser, baseURL, PHONE, { prefs: { phoneTextSize } });
    const measured = await layout(page, composer);
    // +, agent, permission, model, branch, dictation, send.
    expect(measured.controls.length).toBe(7);
    // The model button is its mark alone.
    expect(measured.controls.find((c) => c.name.startsWith('Model settings'))?.glyphs).toHaveLength(1);
    expectRhythm(measured, 14.25, 26);
    await context.close();
  }
});

test('narrow phone: chips that drop their labels keep the rhythm', async ({ browser, baseURL }) => {
  const { context, page, composer } = await boot(browser, baseURL, { width: 375, height: 812, phone: true });
  await expect(page.locator(composer).locator('.composer-agent-chip')).toHaveAttribute('data-icononly', 'true');
  expectRhythm(await layout(page, composer), 14.25, 26);
  await context.close();
});

// ⏵⏵ is wider than tall, unlike the shields, so YOLO has a share of its own.
test('YOLO\'s ⏵⏵ draws the one glyph size on desktop and on a phone', async ({ browser, baseURL }) => {
  for (const [view, drawn, gap] of [[DESKTOP, 12.5, 21.5], [PHONE, 14.25, 26]] as const) {
    const { context, page, composer } = await boot(browser, baseURL, view, { yolo: true });
    expectRhythm(await layout(page, composer), drawn, gap);
    await context.close();
  }
});

test('Home keeps the same rhythm on desktop and on a phone', async ({ browser, baseURL }) => {
  for (const [view, drawn, gap] of [[DESKTOP, 12.5, 21.5], [PHONE, 14.25, 26]] as const) {
    const { context, page, composer } = await boot(browser, baseURL, view, { home: true });
    expectRhythm(await layout(page, composer), drawn, gap);
    await context.close();
  }
});
