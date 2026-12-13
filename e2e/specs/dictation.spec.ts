import { test, expect, type Page } from '@playwright/test';
import type { DictationEvent } from 'michi-shared';
import { installMockApi, sseBody } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';
import { installControlledChatStream, pushChatStream, controlledStreamState } from '../fixtures/controlledChatStream';

type DictationWindow = Window & { nextDictationFrame?: () => void; tracksStopped?: number };
/** The bodies of POST /api/dictation, in order. */
const starts: unknown[] = [];
async function boot(page: Page, { home = false } = {}) {
  starts.length = 0;
  const events: DictationEvent[] = [
    { type: 'partial', resultId: 'r', text: '听写。' }, { type: 'partial', resultId: 'r', text: '听写，' },
    { type: 'final', resultId: 'r', text: '听写，test' }, { type: 'done' },
  ];
  await installMockApi(page, { custom: async route => {
    const path = new URL(route.request().url()).pathname;
    if (!path.startsWith('/api/dictation')) return false;
    if (path.endsWith('/stream')) await route.fulfill({ contentType: 'text/event-stream',
      body: sseBody(events.map(data => ({ event: 'dictation', data }))) });
    else {
      if (path === '/api/dictation') starts.push(route.request().postDataJSON());
      await route.fulfill({ json: path.endsWith('/status') ? { available: true } : path === '/api/dictation' ? { id: 'voice' } : {} });
    }
    return true;
  } });
  await installControlledChatStream(page);
  await page.addInitScript(() => {
    const win = window as DictationWindow;
    win.tracksStopped = 0;
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: async () => ({
      getTracks: () => [{ stop: () => { win.tracksStopped = (win.tracksStopped ?? 0) + 1; } }],
    }) } });
    Object.defineProperty(window, 'AudioContext', { value: class {
      audioWorklet = { addModule: async () => {} };
      resume = async () => {};
      close = async () => {};
      createMediaStreamSource = () => ({ connect() {} });
    } });
    Object.defineProperty(window, 'AudioWorkletNode', { value: class {
      port = { onmessage: (_event: { data: string }) => {}, postMessage: () => this.port.onmessage({ data: 'ended' }), close() {} };
      connect() {}
      disconnect() {}
    } });
    // Playwright fulfills one body. Release its real SSE frames independently
    // so the test can inspect the decoration before the final replaces it.
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const res = await original(input, init);
      const url = input instanceof Request ? input.url : String(input);
      if (!url.endsWith('/dictation/voice/stream')) return res;
      const chunks = (await res.text()).trimEnd().split('\n\n');
      return new Response(new ReadableStream({ start(controller) {
        win.nextDictationFrame = () => {
          controller.enqueue(new TextEncoder().encode(chunks.shift() + '\n\n'));
          if (!chunks.length) { controller.close(); delete win.nextDictationFrame; }
        };
        init?.signal?.addEventListener('abort', () => { delete win.nextDictationFrame; controller.error(new Error('Ended')); });
      } }), { headers: res.headers });
    };
    const nodes = { root: { nodeId: 'root', title: 'Voice note', kind: 'chat', chatId: null, projectId: 'voice', status: 'idle',
      followUps: [], messagesLoaded: true, messages: [{ id: 'm', role: 'user', text: 'Voice note', toolCalls: [], createdAt: 1 }] } };
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:state', JSON.stringify({ version: 6, activeProjectId: 'voice', nodes, projects: [{
      id: 'voice', name: 'Dictation', createdAt: 1, chatIds: ['root'], activeTreeId: 'tree', edges: [],
      trees: [{ id: 'tree', rootNodeId: 'root', name: 'Voice note', createdAt: 1, lastActiveAt: 2 }],
    }] }));
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: true, reduceMotion: true }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'voice::tree': ['root'] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'voice::tree': 'root' }));
  });
  await page.goto('/');
  if (home) {
    // Home's composer (ManageComposer) starts a new chat; its mic is the same.
    const card = page.locator('.terminal-composer').filter({ has: page.locator('.composer-dictate') }).first();
    await card.waitFor();
    return { card, mic: card.locator('.composer-dictate'), field: card.locator('[contenteditable="true"]'), send: card.getByRole('button', { name: /^Send/ }) };
  }
  await openThreadFromSidebar(page, 'Voice note');
  const card = page.locator('.terminal-dashboard .terminal-composer');
  return { card, mic: card.locator('.composer-dictate'), field: card.locator('[contenteditable="true"]'), send: card.getByRole('button', { name: 'Send (Enter)', exact: true }) };
}
/** "Listening…" sits where the field's first line is: level with ›_ and at the text's start. */
async function expectPlaceholderAligned(card: import('@playwright/test').Locator) {
  const m = await card.evaluate(root => {
    const box = (el: Element) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect(); };
    const text = box(root.querySelector('.mention-editor-placeholder')!);
    const prompt = root.querySelector('.terminal-composer__prompt');
    const line = root.querySelector('.ProseMirror p')!.getBoundingClientRect();
    const p = prompt && getComputedStyle(prompt).display !== 'none' ? box(prompt) : null;
    return { centre: p ? (text.top + text.height / 2) - (p.top + p.height / 2) : 0, left: text.left - line.left, top: text.top - line.top };
  });
  expect(Math.abs(m.centre), 'level with ›_').toBeLessThanOrEqual(1);
  expect(Math.abs(m.left), 'at the text start').toBeLessThanOrEqual(1);
  expect(Math.abs(m.top), 'on the first line').toBeLessThanOrEqual(1);
}
async function next(page: Page) {
  await page.waitForFunction(() => typeof (window as DictationWindow).nextDictationFrame === 'function');
  await page.evaluate(() => (window as DictationWindow).nextDictationFrame!());
}

test.describe('desktop dictation', () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test('revises a decoration, commits one undo step and cancels a partial with Escape', async ({ page }) => {
    const { card, mic, field, send } = await boot(page);
    expect((await mic.boundingBox())!.x).toBeLessThan((await send.boundingBox())!.x);
    await mic.click();
    await expect(card.getByText('Listening…')).toBeVisible();
    await expectPlaceholderAligned(card);
    await expect(mic).toHaveAccessibleName('Stop dictation');
    await expect(mic).toHaveAttribute('aria-pressed', 'true');
    await next(page);
    const partial = card.locator('.dictation-partial');
    await expect(partial).toHaveText('听写。');
    const muted = await partial.evaluate(el => {
      const probe = document.createElement('span'); probe.style.color = 'var(--term-muted)'; el.append(probe);
      const matches = getComputedStyle(el).color === getComputedStyle(probe).color; probe.remove(); return matches;
    });
    expect(muted).toBe(true);
    await next(page);
    await expect(partial).toHaveText('听写，');
    await next(page);
    await expect(partial).toHaveCount(0);
    await expect(field).toHaveText('听写，test');
    await next(page);
    await field.focus();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(field).toHaveText('');
    await mic.click();
    await next(page);
    await page.keyboard.press('Escape');
    await expect(mic).toHaveAccessibleName('Dictate');
    await expect(partial).toHaveCount(0);
    await expect(field).toHaveText('');
    expect(await page.evaluate(() => (window as DictationWindow).tracksStopped)).toBe(2);
  });
});

test.describe('phone dictation', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('keeps the mic beside the send plate and listens without opening the keyboard', async ({ page }) => {
    const { card, mic, field, send } = await boot(page);
    await expect(card).toHaveAttribute('data-collapsed', 'true');
    await expect(send).toBeDisabled();
    const controls = [card.locator('.composer-attach'), card.getByText('Reply…', { exact: true }), mic, send];
    const boxes = await Promise.all(controls.map(control => control.boundingBox()));
    const xs = boxes.map(box => box!.x);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    expect(boxes[2]).toMatchObject({ width: 40, height: 40 });
    await mic.tap();
    await expect(field).not.toBeFocused();
    await expect(card).not.toHaveAttribute('data-collapsed', 'true');
    await next(page);
    await mic.tap();
    await next(page); await next(page); await next(page);
    await send.tap();
    await expect.poll(async () => (await controlledStreamState(page)).requests.length).toBe(1);
    await pushChatStream(page, [{ event: 'chunk', data: { text: 'Working' } }]);
    await expect(card).toHaveAttribute('data-collapsed', 'true');
    await expect(card.getByRole('button', { name: 'Stop stream' })).toBeVisible();
    expect((await mic.boundingBox())!.x).toBeCloseTo(xs[2], 0);
  });
});

test.describe('dictation on Home', () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test('a new chat starts from a dictated first message', async ({ page }) => {
    const { card, mic, field, send } = await boot(page, { home: true });
    expect((await mic.boundingBox())!.x).toBeLessThan((await send.boundingBox())!.x);
    await mic.click();
    await expect(card.locator('.mention-editor-placeholder')).toHaveText('Listening…');
    await expectPlaceholderAligned(card);
    await next(page);
    await expect(card.locator('.dictation-partial')).toHaveText('听写。');
    await next(page); await next(page); await next(page);
    await expect(field).toHaveText('听写，test');
    await expect(mic).toHaveAccessibleName('Dictate');
    // Automatic language by default (owner 2026-12-03).
    expect(starts).toEqual([{ language: 'auto' }]);
    await send.click();
    await expect.poll(async () => (await controlledStreamState(page)).requests.length).toBe(1);
    expect(JSON.stringify((await controlledStreamState(page)).requests[0].body)).toContain('听写，test');
  });
});

test.describe('dictation on the phone Home', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('the mic sits before Send and a tap does not raise the keyboard', async ({ page }) => {
    const { mic, field, send } = await boot(page, { home: true });
    const [micBox, sendBox] = [await mic.boundingBox(), await send.boundingBox()];
    expect(micBox!.x).toBeLessThan(sendBox!.x);
    expect(micBox).toMatchObject({ width: 40, height: 40 });
    await field.evaluate(el => (el as HTMLElement).blur());
    await mic.tap();
    await expect(field).not.toBeFocused();
    await expect(mic).toHaveAttribute('aria-pressed', 'true');
  });
});
