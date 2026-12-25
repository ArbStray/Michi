import { useState } from 'react';
import { AnimatePresence, MotionGlobalConfig } from 'motion/react';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompanionItemDto } from 'michi-shared';
import { companionItem, companionSnapshot } from '../../../test/companionFixtures';
import { companionTodayView, type CompanionTodayEntry } from '../../../state/companion/companionToday';
import { useRowSwipe } from '../../../hooks/useRowSwipe';
import { FRESH_MS } from '../../../motion/useFresh';
import { resetCompanionStoreForTests } from '../../../state/companion/companionStore';
import { resetUndoStackForTests, undoLatest } from '../../../state/undoStack';
import { CompanionItemRow } from './CompanionItemRow';

// How a Today row leaves and comes back (design-ba/g3 #sec-today, owner
// 2026-11-30): the row the user acted on stays as an inert ghost that
// collapses, any other leaves in one frame, and a row the user's Undo put back
// enters. The frames themselves are recorded in
// e2e/specs/companion-today-motion.spec.ts; this pins what the row decides.

const mocks = vi.hoisted(() => ({ act: vi.fn(), toast: Object.assign(vi.fn(), { error: vi.fn() }) }));
vi.mock('../../../hooks/useRowSwipe', { spy: true });
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('../../MentionEditor', () => import('../../../test/mentionEditorStub'));
vi.mock('../../../state/companion/companionStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../state/companion/companionStore')>()),
  actOnCompanionItem: mocks.act,
}));

const NOW = 10_000_000;
const pipe = companionItem('cmi-pipe', {
  title: 'Pipeline Checkout is blocked', source: 'pipeline', subtype: 'pipeline_blocked', status: 'seen', itemKey: 'pipeline:Checkout',
  facts: { pipeline: 'Checkout', failing: true, failingProd: true }, changedAt: NOW - 60_000,
});
const cr = companionItem('cmi-cr', { title: 'CR-1 needs attention', summary: '2 unresolved comments', status: 'seen', changedAt: NOW - 5 * 60_000, facts: { cr: 'CR-1', threadsAwaitingYou: 2 } });

function rows(items: CompanionItemDto[]): CompanionTodayEntry[] {
  const snapshot = companionSnapshot({ items });
  return companionTodayView({ items: snapshot.items, settings: snapshot.settings, activity: [] }, NOW).waiting.rows;
}

/** Today's Needs you list as the store feeds it: `remove` drops an item as the store's view would. */
let remove!: (id: string) => void;
let add!: (item: CompanionItemDto) => void;
function List({ initial }: { initial: CompanionItemDto[] }) {
  const [items, setItems] = useState(initial);
  remove = (id) => setItems((current) => current.filter((item) => item.id !== id));
  add = (item) => setItems((current) => [...current, item]);
  return (
    <AnimatePresence initial={false}>
      {rows(items).map((entry) => <CompanionItemRow key={entry.key} entry={entry} clock={NOW} arrivedAt={NOW} open={new Set()} onToggle={() => {}} onOpen={() => {}} onAsk={() => {}} />)}
    </AnimatePresence>
  );
}

const rowOf = (id: string) => document.querySelector<HTMLElement>(`.companion-row[data-item-id="${id}"]`);

// setupTests skips animations; here they run, so a row's first frame (its initial) can be read.
beforeAll(() => { MotionGlobalConfig.skipAnimations = false; });
afterAll(() => { MotionGlobalConfig.skipAnimations = true; });
beforeEach(() => {
  resetUndoStackForTests();
  resetCompanionStoreForTests();
  mocks.act.mockReset();
  mocks.toast.mockReset();
});

describe('a Today row leaving and coming back', () => {
  it('stays as an inert, collapsing ghost when the user marked it done, so the rows under it glide up', async () => {
    // The store drops the row in the same commit the action starts, as actOnCompanionItem's publish does.
    mocks.act.mockImplementation(async (id: string) => { remove(id); return { ...pipe, status: 'dismissed' }; });
    render(<List initial={[pipe, cr]} />);
    const hit = rowOf('cmi-pipe')!.querySelector('.companion-hit')!;
    act(() => { fireEvent.keyDown(hit, { key: 'd' }); });
    expect(mocks.act).toHaveBeenCalledWith('cmi-pipe', { action: 'dismiss', version: pipe.version });
    const ghost = rowOf('cmi-pipe');
    expect(ghost, 'the row is still there as a ghost').not.toBeNull();
    expect(ghost!.hasAttribute('data-leaving')).toBe(true);
    expect(ghost!.hasAttribute('inert')).toBe(true);
    expect(ghost!.getAttribute('aria-hidden')).toBe('true');
    // The COLLAPSE recipe clips the ghost while its height goes to 0.
    await waitFor(() => expect(ghost!.style.overflow).toBe('hidden'));
    expect(rowOf('cmi-cr')!.hasAttribute('data-leaving')).toBe(false);
    await waitFor(() => expect(rowOf('cmi-pipe')).toBeNull(), { timeout: 2000 });
  });

  it('finishes a swipe whose server response arrives after the ghost has unmounted', async () => {
    let respond!: () => void;
    mocks.act.mockImplementation((id: string) => {
      remove(id);
      return new Promise<void>((resolve) => { respond = resolve; });
    });
    render(<List initial={[pipe]} />);
    const swipe = vi.mocked(useRowSwipe).mock.lastCall![2];
    const finished = vi.fn();
    act(() => { void swipe.right().then(finished); });
    await waitFor(() => expect(rowOf(pipe.id)).toBeNull());
    await act(async () => respond());
    expect(finished).toHaveBeenCalledOnce();
  });

  it('leaves in one frame, never clipped or collapsed, when something else took it away', async () => {
    render(<List initial={[pipe, cr]} />);
    act(() => remove('cmi-pipe'));
    const ghost = rowOf('cmi-pipe');
    if (ghost) {
      expect(ghost.hasAttribute('inert')).toBe(true);
      expect(ghost.style.overflow).not.toBe('hidden');
      expect(ghost.style.height).toBe('');
    }
    await waitFor(() => expect(rowOf('cmi-pipe')).toBeNull());
    expect(rowOf('cmi-pipe')).toBeNull();
  });

  it.each([false, true])('enters once for a slow Undo with an old arrival (response before mount: %s)', async (confirmedFirst) => {
    render(<List initial={[cr]} />);
    act(() => add(pipe));
    // motion writes the settled target as the row's style; an entrance starts from ENTRANCE.
    expect(rowOf('cmi-pipe')!.style.opacity, 'a poll’s arrival is settled').toBe('1');
    mocks.act.mockImplementationOnce(async () => { remove(pipe.id); return pipe; });
    fireEvent.keyDown(rowOf(pipe.id)!.querySelector('.companion-hit')!, { key: 'd' });
    await waitFor(() => expect(rowOf(pipe.id)).toBeNull());
    let confirm!: () => void;
    mocks.act.mockReturnValue(new Promise<CompanionItemDto>(resolve => { confirm = () => resolve(pipe); }));
    const request = undoLatest();
    const realNow = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(realNow + FRESH_MS * 2);
    if (confirmedFirst) {
      resetCompanionStoreForTests({ snapshot: companionSnapshot({ items: [pipe] }) });
      confirm();
      expect(await request).toBe('undone');
    }
    act(() => add(pipe));
    clock.mockRestore();
    if (!confirmedFirst) {
      confirm();
      expect(await request).toBe('undone');
    }
    expect(rowOf('cmi-pipe')!.style.opacity, 'an undone row starts its entrance').toBe('0');
    await waitFor(() => expect(rowOf('cmi-pipe')!.style.opacity).toBe('1'));
    act(() => remove(pipe.id));
    await waitFor(() => expect(rowOf(pipe.id)).toBeNull());
    act(() => add(pipe));
    expect(rowOf(pipe.id)!.style.opacity).toBe('1');
  });
});
