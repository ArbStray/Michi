import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { BranchQuoteUnderline, type BranchQuoteAnchor } from './BranchQuoteUnderline';
import { ReplyQuoteEditContext, type ReplyQuoteEdit } from './ReplyQuoteEdit';
import type { ReplyQuote } from '../../state/replyQuotes';

const H = vi.hoisted(() => ({ phone: false }));
vi.mock('../../hooks/usePhoneLayout', () => ({ usePhoneLayout: () => H.phone, isPhoneLayout: () => H.phone }));

const oneAnchor: BranchQuoteAnchor[] = [{
  childNodeId: 'c1',
  title: 'follow-up branch',
  createdAt: Date.now(),
  status: 'idle',
  question: 'Which ones?',
  reply: 'Mode changes and usage.',
  onOpen: vi.fn(),
}];

describe('BranchQuoteUnderline', () => {
  it('shows hover card on pointerEnter; hides on pointerLeave', async () => {
    const { container } = render(<BranchQuoteUnderline anchors={oneAnchor}>x</BranchQuoteUnderline>);
    const span = container.querySelector('.t-branch-anchor-underline')!;
    fireEvent.pointerEnter(span);
    const item = await screen.findByRole('button', { name: 'Open branch: follow-up branch' });
    // The branch reads as a footnote: what was asked in it and what it said.
    expect(item.querySelector('.t-branch-card-exchange')?.textContent).toBe('youWhich ones?michiMode changes and usage.');
    // A quiet branch shows its age, not "Idle".
    expect(item.querySelector('.t-branch-card-state')?.textContent).toBe('now');
    fireEvent.pointerLeave(span);
    await waitFor(() => expect(screen.queryByText('follow-up branch')).toBeFalsy());
  });

  it('shows two branches with their exchange, a running one as typing, and any more on one line', () => {
    const anchors: BranchQuoteAnchor[] = [
      oneAnchor[0],
      { ...oneAnchor[0], childNodeId: 'c2', title: 'running branch', status: 'streaming', reply: undefined },
      { ...oneAnchor[0], childNodeId: 'c3', title: 'third branch', status: 'error' },
    ];
    render(<BranchQuoteUnderline anchors={anchors}>x</BranchQuoteUnderline>);
    fireEvent.pointerEnter(screen.getByRole('button', { name: 'x' }));
    const card = screen.getByRole('group', { name: '3 branches from this passage' });
    const items = Array.from(card.querySelectorAll('.t-branch-card-item'));
    expect(items.map((item) => item.classList.contains('is-compact'))).toEqual([false, false, true]);
    expect(items[1].textContent).toContain('Running');
    expect(items[1].querySelector('.t-branch-card-exchange')?.textContent).toBe('youWhich ones?michiWriting a reply');
    expect(items[2].querySelector('.t-branch-card-exchange')).toBeNull();
    expect(items[2].textContent).toContain('Needs attention');
  });

  it('lets the keyboard reach the card: focus opens it, Enter enters it, Esc returns', () => {
    render(<BranchQuoteUnderline anchors={oneAnchor}>x</BranchQuoteUnderline>);
    const underline = screen.getByRole('button', { name: 'x' });
    act(() => underline.focus());
    expect(underline.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(underline, { key: 'Enter' });
    const row = screen.getByRole('button', { name: 'Open branch: follow-up branch' });
    expect(document.activeElement).toBe(row);
    fireEvent.keyDown(row, { key: 'Escape' });
    expect(screen.queryByRole('group')).toBeNull();
    expect(document.activeElement).toBe(underline);
  });

  it('shows one card at a time when the pointer moves between passages', async () => {
    const other: BranchQuoteAnchor[] = [{ ...oneAnchor[0], childNodeId: 'c2', title: 'second branch' }];
    render(<>
      <BranchQuoteUnderline anchors={oneAnchor}>first</BranchQuoteUnderline>
      <BranchQuoteUnderline anchors={other}>second</BranchQuoteUnderline>
    </>);
    fireEvent.pointerEnter(screen.getByRole('button', { name: 'first' }));
    fireEvent.pointerEnter(screen.getByRole('button', { name: 'second' }));
    expect(screen.queryByText('follow-up branch')).toBeNull();
    expect(screen.getByText('second branch')).toBeTruthy();
  });
});

// jsdom has no PointerEvent, so fireEvent would drop the pointer's position.
class TestPointerEvent extends MouseEvent {
  pointerType: string;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerType = init.pointerType ?? 'mouse';
  }
}

describe('BranchQuoteUnderline card place', () => {
  const boxes = new Map<string, [number, number, number, number]>([
    // left, top, width, height
    ['passage', [40, 100, 200, 20]],
    ['lead', [20, 100, 700, 20]],
    ['list', [20, 130, 700, 120]],
    ['after', [20, 280, 700, 20]],
  ]);
  const original = HTMLElement.prototype.getBoundingClientRect;
  beforeEach(() => {
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const key = this.dataset.box ?? (this.classList.contains('t-branch-anchor-underline') ? 'passage' : '');
      const box = boxes.get(key);
      return box ? new DOMRect(...box) : new DOMRect(0, 0, 0, 0);
    };
    vi.stubGlobal('PointerEvent', TestPointerEvent);
  });
  afterEach(() => {
    HTMLElement.prototype.getBoundingClientRect = original;
    vi.unstubAllGlobals();
  });

  const renderInProse = () => render(
    <div className="prose">
      <p data-box="lead">Open it <BranchQuoteUnderline anchors={oneAnchor}>in place</BranchQuoteUnderline>, with four things:</p>
      <ol data-box="list"><li>one</li><li>two</li></ol>
      <p data-box="after">Freed rows keep their jump.</p>
    </div>,
  );

  it('opens below the whole block: the paragraph and the list it leads into', async () => {
    renderInProse();
    fireEvent.pointerEnter(screen.getByRole('button', { name: 'in place' }));
    const card = await screen.findByRole('group');
    // The list ends at 250; the card sits 6px below it, covering none of it.
    expect(card.style.top).toBe('256px');
  });

  it('in a list, opens below the passage\'s own item, not the whole list', async () => {
    boxes.set('item', [20, 100, 700, 40]);
    render(
      <div className="prose">
        <ul data-box="list">
          <li data-box="item">Needs: <BranchQuoteUnderline anchors={oneAnchor}>in place</BranchQuoteUnderline><ul><li>nested</li></ul></li>
          <li>two</li>
        </ul>
      </div>,
    );
    fireEvent.pointerEnter(screen.getByRole('button', { name: 'in place' }));
    const card = await screen.findByRole('group');
    // The item, nested list included, ends at 140; the list at 250.
    expect(card.style.top).toBe('146px');
    boxes.delete('item');
  });

  it('in a table, opens below the passage\'s own row', async () => {
    boxes.set('row', [20, 100, 700, 30]);
    render(
      <div className="prose">
        <table data-box="list"><tbody>
          <tr data-box="row"><td><BranchQuoteUnderline anchors={oneAnchor}>in place</BranchQuoteUnderline></td></tr>
          <tr><td>two</td></tr>
        </tbody></table>
      </div>,
    );
    fireEvent.pointerEnter(screen.getByRole('button', { name: 'in place' }));
    const card = await screen.findByRole('group');
    expect(card.style.top).toBe('136px');
    boxes.delete('row');
  });

  it('stays open while the pointer crosses the block to the card, and closes off it', async () => {
    renderInProse();
    const passage = screen.getByRole('button', { name: 'in place' });
    fireEvent.pointerEnter(passage);
    await screen.findByRole('group');
    fireEvent.pointerLeave(passage, { clientX: 100, clientY: 160 });
    fireEvent.pointerMove(document, { clientX: 100, clientY: 240 });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(screen.queryByRole('group')).toBeTruthy();
    fireEvent.pointerMove(document, { clientX: 760, clientY: 160 });
    await waitFor(() => expect(screen.queryByRole('group')).toBeNull());
  });
});

describe('BranchQuoteUnderline drawing', () => {
  const draws: { keyframes: Keyframe[]; animation: { onfinish: (() => void) | null; cancel: () => void } }[] = [];
  beforeEach(() => {
    draws.length = 0;
    // jsdom has no Web Animations.
    HTMLElement.prototype.animate = vi.fn(function (keyframes: Keyframe[]) {
      const animation = { onfinish: null as (() => void) | null, cancel: vi.fn() };
      draws.push({ keyframes, animation });
      return animation as unknown as Animation;
    }) as unknown as HTMLElement['animate'];
  });
  afterEach(() => {
    delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
    delete document.documentElement.dataset.reduceMotion;
  });
  // A branch draws once per session, so every test makes its own.
  let made = 0;
  const branch = (createdAt = Date.now()): BranchQuoteAnchor => ({ ...oneAnchor[0], childNodeId: `drawn-${++made}`, createdAt });

  it('draws the underline of a branch made just now from the left, then settles it', () => {
    const { container } = render(<BranchQuoteUnderline anchors={[branch()]}>x</BranchQuoteUnderline>);
    const span = container.querySelector('.t-branch-anchor-underline') as HTMLElement;
    expect(draws).toHaveLength(1);
    const [from, to] = draws[0].keyframes;
    expect(String(from.maskSize).endsWith('0% 100%')).toBe(true);
    expect(String(to.maskSize).endsWith(', 100% 100%')).toBe(true);
    // Room under the text, for the mask to reach the underline, only while drawing.
    expect(span.style.paddingBottom).toBe('8px');
    act(() => draws[0].animation.onfinish?.());
    expect(span.style.paddingBottom).toBe('');
  });

  it('shows a hydrated passage settled, and honours reduced motion', () => {
    render(<BranchQuoteUnderline anchors={[branch(Date.now() - 60_000)]}>old</BranchQuoteUnderline>);
    expect(draws).toHaveLength(0);
    document.documentElement.dataset.reduceMotion = 'on';
    render(<BranchQuoteUnderline anchors={[branch()]}>new</BranchQuoteUnderline>);
    expect(draws).toHaveLength(0);
  });

  it('draws each branch once: a passage remounted by the next branch stays settled', () => {
    const first = branch();
    const { unmount } = render(<BranchQuoteUnderline anchors={[first]}>first passage</BranchQuoteUnderline>);
    expect(draws).toHaveLength(1);
    unmount();
    // A second branch from the same message re-parses its marks within the
    // fresh window: the first passage remounts, the second one is new.
    const second = branch();
    render(<>
      <BranchQuoteUnderline anchors={[first]}>first passage</BranchQuoteUnderline>
      <BranchQuoteUnderline anchors={[second]}>second passage</BranchQuoteUnderline>
    </>);
    expect(draws).toHaveLength(2);
    // Another quote of the first passage draws it for the new branch alone.
    render(<BranchQuoteUnderline anchors={[first, branch()]}>first passage again</BranchQuoteUnderline>);
    expect(draws).toHaveLength(3);
  });

  it('settles an unfinished draw when the passage goes', () => {
    const { container, unmount } = render(<BranchQuoteUnderline anchors={[branch()]}>x</BranchQuoteUnderline>);
    const span = container.querySelector('.t-branch-anchor-underline') as HTMLElement;
    unmount();
    expect(draws[0].animation.cancel).toHaveBeenCalled();
    expect(span.style.paddingBottom).toBe('');
  });
});

describe('BranchQuoteUnderline editing a reply still in the composer', () => {
  const draftComment: ReplyQuote = { key: 'draft:c1', kind: 'comment', text: 'x', note: 'first note', pending: true, draft: true, commentId: 'c1' };
  const draftQuote: ReplyQuote = { key: 'draft:quote', kind: 'quote', text: 'x', pending: true, draft: true };
  const sent: ReplyQuote = { key: 'u1:c2', kind: 'comment', text: 'x', note: 'sent note', at: Date.now() };
  const edits = (): ReplyQuoteEdit => ({ saveComment: vi.fn(), removeComment: vi.fn(), saveQuote: vi.fn(), removeQuote: vi.fn() });
  const renderWith = (replies: ReplyQuote[], edit: ReplyQuoteEdit) => render(
    <ReplyQuoteEditContext.Provider value={edit}>
      <BranchQuoteUnderline anchors={[]} replies={replies}>x</BranchQuoteUnderline>
    </ReplyQuoteEditContext.Provider>,
  );
  afterEach(() => { H.phone = false; });

  it('edits in the card: the row opens its editor, Save keeps the card and Delete removes', async () => {
    const edit = edits();
    renderWith([draftComment, sent], edit);
    fireEvent.pointerEnter(screen.getByRole('button', { name: 'x' }));
    // Only the unsent one can be changed.
    expect(screen.queryAllByRole('button', { name: 'Edit comment' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Edit comment' }));
    const field = screen.getByRole('textbox', { name: 'Comment' }) as HTMLTextAreaElement;
    expect(field.value).toBe('first note');
    expect(document.activeElement).toBe(field);
    // An open editor keeps the card when the pointer leaves.
    fireEvent.pointerLeave(screen.getByRole('button', { name: 'x' }));
    await new Promise((r) => setTimeout(r, 150));
    fireEvent.change(field, { target: { value: 'second note' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(edit.saveComment).toHaveBeenCalledWith('c1', 'second note');
    expect(screen.getByRole('group', { name: '2 replies to this passage' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit comment' }));

    fireEvent.click(screen.getByRole('button', { name: 'Edit comment' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete comment' }));
    expect(edit.removeComment).toHaveBeenCalledWith('c1');
  });

  it('a quote given words becomes a comment; Esc leaves it as it was', () => {
    const edit = edits();
    renderWith([draftQuote], edit);
    fireEvent.pointerEnter(screen.getByRole('button', { name: 'x' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit quote' }));
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Note on the quote' }), { key: 'Escape' });
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit quote' }));
    const field = screen.getByRole('textbox', { name: 'Note on the quote' });
    fireEvent.change(field, { target: { value: 'why?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(edit.saveQuote).toHaveBeenCalledWith('why?');
  });

  it('on a phone the row opens the bottom sheet comments are written in', () => {
    H.phone = true;
    const edit = edits();
    renderWith([draftComment], edit);
    fireEvent.click(screen.getByRole('button', { name: 'x' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit comment' }));
    expect(screen.queryByRole('group', { name: 'Reply to this passage' })).toBeNull();
    const sheet = document.querySelector('.sel-actions-term-composer.is-sheet')!;
    const field = sheet.querySelector('textarea')!;
    expect(field.value).toBe('first note');
    fireEvent.change(field, { target: { value: 'from the phone' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save comment' }));
    expect(edit.saveComment).toHaveBeenCalledWith('c1', 'from the phone');
  });

  it.each([0, 300])('on a phone saving lowers the keyboard when the viewport reports %ipx covered', (covered) => {
    H.phone = true;
    const viewport = Object.assign(new EventTarget(), { height: window.innerHeight - covered, offsetTop: 0, scale: 1 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
    try {
      renderWith([draftComment], edits());
      fireEvent.click(screen.getByRole('button', { name: 'x' }));
      fireEvent.click(screen.getByRole('button', { name: 'Edit comment' }));
      const field = document.querySelector<HTMLTextAreaElement>('.sel-actions-term-composer.is-sheet textarea')!;
      expect(document.activeElement).toBe(field);
      fireEvent.change(field, { target: { value: 'from the phone' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save comment' }));
      // The sheet is still fading out; its field has already let go.
      expect(field.isConnected).toBe(true);
      expect(document.activeElement).toBe(document.body);
    } finally {
      delete (window as { visualViewport?: unknown }).visualViewport;
    }
  });
});
