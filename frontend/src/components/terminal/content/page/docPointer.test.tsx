import { render, screen } from '@testing-library/react';
import type { PageDto } from 'michi-shared';
import { afterEach, describe, expect, it } from 'vitest';
import NativePageDocument from '../../spaces/NativePageDocument';
import { attachDocPointer, trackDocPointer } from './docPointer';

const pointer = (type: string, target: Element, pointerType = 'mouse') => {
  const event = new MouseEvent(type, { bubbles: type === 'pointerover' });
  Object.defineProperty(event, 'pointerType', { value: pointerType });
  target.dispatchEvent(event);
};

function doc() {
  document.body.innerHTML = `
    <main class="michi-doc">
      <div class="michi-doc-block" id="outer">
        <span id="outer-text">outer</span>
        <div class="michi-doc-slot" id="slot-outer">
          <button id="outer-button">add</button>
          <div class="michi-doc-block" id="inner"><span id="inner-text">inner</span>
            <div class="michi-doc-slot" id="slot-inner"><button id="inner-button">add</button></div>
          </div>
        </div>
      </div>
      <div class="michi-doc-block" id="other"><div class="michi-doc-slot" id="slot-other"><button id="other-button">add</button></div></div>
      <p id="gap">between</p>
    </main>
    <button id="outside">outside</button>`;
  const main = document.querySelector<HTMLElement>('.michi-doc')!;
  return { main, $: (id: string) => document.getElementById(id)! };
}
const marked = () => [...document.querySelectorAll('[data-pointer]')].map((el) => el.id || el.className);
const away = () => [...document.querySelectorAll('[data-pointer-elsewhere]')].map((el) => el.id);
const lit = () => [...document.querySelectorAll('[data-lit]')].map((el) => el.id);

afterEach(() => { document.body.innerHTML = ''; });

describe('trackDocPointer', () => {
  it('marks only the innermost block under the pointer', () => {
    const { main, $ } = doc();
    const untrack = trackDocPointer(main);
    pointer('pointerover', $('inner-text'));
    expect(marked()).toEqual(['inner']);
    pointer('pointerover', $('outer-text'));
    expect(marked()).toEqual(['outer']);
    pointer('pointerover', $('gap'));
    expect(marked()).toEqual([]);
    pointer('pointerover', $('inner-text'));
    pointer('pointerleave', main);
    expect(marked()).toEqual([]);
    untrack();
  });

  it('keeps a tap’s marks after the finger lifts, as the browser keeps :hover', () => {
    const { main, $ } = doc();
    trackDocPointer(main);
    pointer('pointerover', $('inner-text'), 'touch');
    pointer('pointerleave', main, 'touch');
    expect(marked()).toEqual(['inner']);
  });

  it('marks a block holding focus while the pointer is on a block outside it', () => {
    const { main, $ } = doc();
    trackDocPointer(main);
    $('outer-button').focus();
    expect(away()).toEqual([]);
    pointer('pointerover', $('other-button'));
    expect(away()).toEqual(['outer']);
    pointer('pointerover', $('inner-text'));
    expect(away()).toEqual([]);
    $('inner-button').focus();
    pointer('pointerover', $('outer-text'));
    expect(away()).toEqual(['inner']);
    pointer('pointerover', $('other-button'));
    expect(away()).toEqual(['outer', 'inner']);
    pointer('pointerover', $('gap'));
    expect(away()).toEqual([]);
    pointer('pointerover', $('other-button'));
    $('outside').focus();
    expect(away()).toEqual([]);
  });

  it('lights the innermost slot under the pointer or holding focus', () => {
    const { main, $ } = doc();
    trackDocPointer(main);
    pointer('pointerover', $('inner-button'));
    expect(lit()).toEqual(['slot-inner']);
    $('outer-button').focus();
    expect(lit()).toEqual(['slot-inner']);
    pointer('pointerover', $('outer-text'));
    expect(lit()).toEqual(['slot-outer']);
    pointer('pointerover', $('outer-button'));
    expect(lit()).toEqual(['slot-outer']);
    $('inner-button').focus();
    expect(lit()).toEqual(['slot-inner']);
    $('other-button').focus();
    expect(lit()).toEqual(['slot-outer', 'slot-other']);
    $('outside').focus();
    expect(lit()).toEqual(['slot-outer']);
  });

  it('removes its marks when it stops', () => {
    const { main, $ } = doc();
    const untrack = trackDocPointer(main);
    $('outer-button').focus();
    pointer('pointerover', $('other-button'));
    untrack();
    expect([marked(), lit(), away()]).toEqual([[], [], []]);
    pointer('pointerover', $('inner-text'));
    expect(marked()).toEqual([]);
  });
});

describe('attachDocPointer', () => {
  it('shares one tracker among the block lists of a document and stops with the last', () => {
    const { main, $ } = doc();
    const first = attachDocPointer($('outer'));
    const second = attachDocPointer($('other'));
    pointer('pointerover', $('inner-text'));
    expect(marked()).toEqual(['inner']);
    first();
    first();
    expect(marked()).toEqual(['inner']);
    second();
    expect(marked()).toEqual([]);
    expect(attachDocPointer(main.parentElement)).toBeTypeOf('function');
  });
});

describe('NativePageDocument', () => {
  it('marks the block under the pointer in the document around it', () => {
    const page = { id: 'pg-1', workspaceId: 'ws-1', parentId: null, position: 0, title: 'Notes', color: null, updatedAt: 1, updatedBy: 'user', pendingProposals: 0, helperNodeId: null, revision: 2, viewVersion: 2,
      blocks: [{ id: 'one', rev: 1, type: 'markdown', text: 'First words.' }, { id: 'two', rev: 1, type: 'markdown', text: 'Second words.' }] } as unknown as PageDto;
    const { container, unmount } = render(<NativePageDocument page={page} onEdit={async () => 'ok'} onOpenPage={() => {}} renderDatabaseRef={() => null} />,
      { wrapper: ({ children }) => <main className="michi-doc">{children}</main> });
    pointer('pointerover', screen.getByText('Second words.'));
    expect([...container.querySelectorAll('.michi-doc-block[data-pointer]')].map((el) => el.textContent)).toEqual([expect.stringContaining('Second words.')]);
    unmount();
  });
});
