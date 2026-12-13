import { test, expect, type Browser, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';

/**
 * Opening a line block whose body lands under the floating composer scrolls
 * the transcript until the body shows, resting where the tail rests (28px
 * above the card). A body taller than the view stops with its row under the
 * top fade instead of scrolling past it. The card chrome's height reveals
 * scroll the same way once their body has grown.
 */

const NODE = 'reveal-node';
const FILLER = Array(6).fill('Each earlier answer runs long enough that the conversation is scrolled to its end.').join(' ');
const NOTE = Array(4).fill('A note between the reads, long enough to wrap over several lines on a phone.').join(' ');

const read = (id: string, at: number) => ({
  id, title: 'Read', kind: 'read', status: 'completed',
  inputJson: JSON.stringify({ file_path: `frontend/src/${id}.ts` }), startedAt: at, endedAt: at + 50,
});

/** A finished turn: its notes and reads fold into one "Worked for" row above `final`. */
function turn(id: string, seq: number, notes: string[], final: string) {
  const tools = notes.map((_, i) => read(`${id}-r${i}`, 1_000 + i * 100));
  let offset = 0;
  const blocks = notes.flatMap((note, i) => {
    offset += note.length;
    return [
      { id: `${id}-n${i}`, kind: 'answer', rawText: note },
      { id: `${id}-b${i}`, kind: 'tool', toolCallId: tools[i].id, section: 'answer', rawOffset: offset },
    ];
  });
  blocks.push({ id: `${id}-final`, kind: 'answer', rawText: final });
  return {
    id, node_id: NODE, role: 'assistant', seq, content: notes.join('') + final,
    tool_calls: JSON.stringify(tools), blocks: JSON.stringify(blocks),
  };
}

const workspace = {
  workspace: { id: 'reveal-ws', name: 'Reveal', active_tree_id: 'reveal-tree', created_at: 1 },
  trees: [{ id: 'reveal-tree', workspace_id: 'reveal-ws', root_node_id: NODE, name: 'Reveal', created_at: 1, last_active_at: 1 }],
  nodes: [{ id: NODE, workspace_id: 'reveal-ws', tree_id: 'reveal-tree', kind: 'chat', title: 'Reveal', runtime_id: 'claude', status: 'idle', created_at: 1 }],
  edges: [], contexts: [],
  messages: [
    ...[1, 2, 3].flatMap((i) => [
      { id: `q${i}`, node_id: NODE, role: 'user', seq: i * 2 - 1, content: `Question ${i}` },
      { id: `a${i}`, node_id: NODE, role: 'assistant', seq: i * 2, content: FILLER },
    ]),
    { id: 'q-tall', node_id: NODE, role: 'user', seq: 7, content: 'Read everything.' },
    turn('tall', 8, Array(6).fill(NOTE), 'All read.'),
    { id: 'q-last', node_id: NODE, role: 'user', seq: 9, content: 'Read two files.' },
    turn('last', 10, ['Reading the first.', ' Then the second.'], ' Both read.'),
  ],
};

async function openPhoneChat(browser: Browser, baseURL: string | undefined) {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await installMockApi(page, { workspaces: [workspace] });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({
    onboardingCompletedAt: 1, sidebarCollapsed: true,
  })));
  await page.goto('/');
  await page.getByRole('button', { name: 'Open sidebar', exact: true }).click();
  await page.locator(`.terminal-sidebar [data-sidebar-row="${NODE}"]`).click();
  const transcript = page.locator(`.terminal-pane[data-node-id="${NODE}"] .terminal-pane__transcript`);
  await expect(page.locator('[data-msg-id="last"]').getByRole('button', { name: /Worked for/ })).toBeVisible();
  await expect.poll(() => transcript.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
  return { context, page, transcript };
}

/** Where an opened fold sits once the transcript stops moving. */
function settled(page: Page, msgId: string) {
  return page.evaluate(async (id) => {
    const transcript = document.querySelector<HTMLElement>('.terminal-pane__transcript')!;
    let last = -1;
    while (transcript.scrollTop !== last) {
      last = transcript.scrollTop;
      await new Promise((r) => setTimeout(r, 120));
    }
    const fold = document.querySelector(`[data-msg-id="${id}"] .agent-line-run--workfold`)!;
    const body = fold.querySelector(':scope > .agent-line-body:not([hidden])')!.getBoundingClientRect();
    return {
      rowTop: Math.round(fold.getBoundingClientRect().top - transcript.getBoundingClientRect().top),
      aboveComposer: Math.round(document.querySelector('.terminal-composer')!.getBoundingClientRect().top - body.bottom),
    };
  }, msgId);
}

test('a block opened under the composer scrolls until its body rests above it', async ({ browser, baseURL }) => {
  const { context, page, transcript } = await openPhoneChat(browser, baseURL);
  try {
    const before = await transcript.evaluate((el) => el.scrollTop);
    await page.locator('[data-msg-id="last"]').getByRole('button', { name: /Worked for/ }).click();
    const { aboveComposer } = await settled(page, 'last');
    // The tail gap; the composer's measured height rounds up, a pixel at most.
    expect(aboveComposer).toBeGreaterThanOrEqual(28);
    expect(aboveComposer).toBeLessThanOrEqual(29);
    expect(await transcript.evaluate((el) => el.scrollTop)).toBeGreaterThan(before);
  } finally {
    await context.close();
  }
});

test('a body taller than the view stops with its row under the top fade', async ({ browser, baseURL }) => {
  const { context, page } = await openPhoneChat(browser, baseURL);
  try {
    await page.locator('[data-msg-id="tall"]').getByRole('button', { name: /Worked for/ }).click();
    const { rowTop, aboveComposer } = await settled(page, 'tall');
    // The default pane-top fade is 30px.
    expect(rowTop).toBe(30);
    expect(aboveComposer).toBeLessThan(0);
  } finally {
    await context.close();
  }
});

/** Every frame's scrollTop for `ms` after `act`, and the transcript's distance from its end then. */
async function framesAfter(page: Page, act: () => Promise<void>, ms = 600) {
  await page.evaluate((ms) => {
    const transcript = document.querySelector<HTMLElement>('.terminal-pane__transcript')!;
    const w = window as unknown as { revealFrames: number[] };
    w.revealFrames = [];
    const t0 = performance.now();
    const tick = () => {
      w.revealFrames.push(transcript.scrollTop);
      if (performance.now() - t0 < ms) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, ms);
  await act();
  await page.waitForTimeout(ms + 100);
  return page.evaluate(() => {
    const transcript = document.querySelector<HTMLElement>('.terminal-pane__transcript')!;
    const last = [...document.querySelectorAll('[data-msg-id]')].pop()!;
    return {
      frames: (window as unknown as { revealFrames: number[] }).revealFrames,
      fromEnd: transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop,
      // Room between the last message and the composer: the tail gap, or a blank.
      tailGap: Math.round(document.querySelector('.terminal-composer')!.getBoundingClientRect().top - last.getBoundingClientRect().bottom),
      hold: (transcript.firstElementChild as HTMLElement).style.minHeight,
    };
  });
}

test('a block closed at the end rides down to the new end over its close and leaves no blank', async ({ browser, baseURL }) => {
  const { context, page, transcript } = await openPhoneChat(browser, baseURL);
  try {
    const row = page.locator('[data-msg-id="last"]').getByRole('button', { name: /Worked for/ });
    const resting = await transcript.evaluate(el => el.scrollTop);
    await row.tap();
    // WebKit can start its opening scroll after the first pair of identical samples.
    await expect.poll(() => transcript.evaluate(el => el.scrollTop)).toBeGreaterThan(resting + 40);
    await settled(page, 'last');
    const opened = await transcript.evaluate((el) => el.scrollTop);
    const { frames, fromEnd, tailGap, hold } = await framesAfter(page, () => row.tap());
    // The tail's own gap above the card (see the first test), not a blank.
    expect(tailGap).toBeGreaterThanOrEqual(28);
    expect(tailGap).toBeLessThanOrEqual(29);
    expect(fromEnd).toBeLessThan(2);
    expect(hold).toBe('');
    const end = frames[frames.length - 1];
    expect(end).toBeLessThan(opened - 40);
    // A slide, not a one-frame drop: several frames between where it was and the new end.
    expect(frames.filter((top) => top < opened - 1 && top > end + 1).length).toBeGreaterThanOrEqual(3);
  } finally {
    await context.close();
  }
});

test('the last answer stays above the phone composer throughout a close at the bottom', async ({ browser, baseURL }) => {
  const { context, page, transcript } = await openPhoneChat(browser, baseURL);
  try {
    const message = page.locator('[data-msg-id="last"]');
    const row = message.getByRole('button', { name: /Worked for/ });
    await row.tap();
    await settled(page, 'last');
    // The open reveals the body. Read the final answer below it, at the very end.
    await message.evaluate(async el => {
      await Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished));
    });
    await transcript.evaluate(el => { el.scrollTop = el.scrollHeight; });
    const motion = row.evaluate(button => new Promise<{ bottom: number; visible: boolean }[]>(resolve => {
      const answer = button.closest('[data-msg-id]')!.querySelectorAll('.prose p');
      const lastLine = answer[answer.length - 1];
      const sample = () => {
        const rect = lastLine.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + 4, rect.top + rect.height / 2);
        return { bottom: rect.bottom, visible: lastLine.contains(hit) };
      };
      button.addEventListener('click', () => {
        const positions = [sample()];
        const frame = () => {
          positions.push(sample());
          const body = document.getElementById(button.getAttribute('aria-controls')!)!;
          if (body.hidden) resolve(positions);
          else requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      }, { capture: true, once: true });
    }));
    await row.tap();
    const frames = await motion;
    expect(frames.every(frame => frame.visible)).toBe(true);
    const positions = frames.map(frame => frame.bottom);
    expect(Math.max(...positions) - Math.min(...positions)).toBeLessThanOrEqual(2);
  } finally {
    await context.close();
  }
});

test('closing during the opening scroll brings the answer to rest without overshooting it', async ({ browser, baseURL }) => {
  const { context, page } = await openPhoneChat(browser, baseURL);
  try {
    const message = page.locator('[data-msg-id="last"]');
    const row = message.getByRole('button', { name: /Worked for/ });
    const limits = await row.evaluate(async (button: HTMLButtonElement) => {
      const answer = button.closest('[data-msg-id]')!.querySelector('.prose p')!;
      const body = document.getElementById(button.getAttribute('aria-controls')!)!;
      const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      const bottom = () => answer.getBoundingClientRect().bottom;
      const rest = bottom();
      button.click();
      await frame();
      // Sample a specific point in the opening slide, regardless of the machine's frame rate.
      const inner = body.firstElementChild!;
      for (const animation of button.closest('[data-msg-id]')!.getAnimations({ subtree: true })) {
        animation.pause();
        animation.currentTime = 60;
      }
      const openedY = new DOMMatrixReadOnly(getComputedStyle(inner).transform).m42;
      const start = bottom();
      button.click();
      await frame();
      const firstTransform = inner.getAnimations().map(a => (a.effect as KeyframeEffect).getKeyframes()[0].transform)
        .find(transform => transform !== undefined);
      const closeFromY = new DOMMatrixReadOnly(String(firstTransform)).m42;
      const positions = [start];
      do {
        positions.push(bottom());
        await frame();
      } while (!body.hidden);
      return {
        jump: Math.abs(closeFromY - openedY),
        above: Math.min(rest, start) - Math.min(...positions),
        below: Math.max(...positions) - Math.max(rest, start),
      };
    });
    expect(limits.jump).toBeLessThanOrEqual(1);
    expect(limits.above).toBeLessThanOrEqual(2);
    expect(limits.below).toBeLessThanOrEqual(2);
  } finally {
    await context.close();
  }
});

test('a block closed away from the end scrolls nothing', async ({ browser, baseURL }) => {
  const { context, page, transcript } = await openPhoneChat(browser, baseURL);
  try {
    const row = page.locator('[data-msg-id="tall"]').getByRole('button', { name: /Worked for/ });
    await row.click();
    await settled(page, 'tall');
    // Read from the top: the close shortens what lies below the view.
    await transcript.evaluate((el) => { el.scrollTop = 0; });
    const { frames, hold } = await framesAfter(page, () => row.evaluate((el: HTMLElement) => el.click()));
    expect(hold).toBe('');
    expect(new Set(frames)).toEqual(new Set([0]));
  } finally {
    await context.close();
  }
});
