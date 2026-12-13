import { followPhoneToast, phoneToastClearance } from './toastPlacement';

function region(top: number, bottom: number, parent: HTMLElement = document.body) {
  const el = document.createElement('div');
  el.setAttribute('data-notice-avoid', '');
  el.getBoundingClientRect = () => ({ top, bottom, height: bottom - top, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) });
  parent.append(el);
  return el;
}

afterEach(() => { document.body.replaceChildren(); });

describe('phoneToastClearance', () => {
  it('clears the docked Composer of the shown pane, not a find bar up top or a pane behind it', () => {
    region(60, 100); // the find bar
    const behind = document.createElement('div');
    behind.setAttribute('inert', '');
    document.body.append(behind);
    region(600, 800, behind);
    region(700, 800); // the shown pane's Composer
    expect(phoneToastClearance(document, 800)).toBe(100);
  });

  it('leaves nothing to clear on a page with no Composer', () => {
    expect(phoneToastClearance(document, 800)).toBe(0);
  });
});

it('moves a standing toast on the phone morph and snaps its bottom when the next typed line wraps', () => {
  let notify = () => {};
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { notify = callback; }
    observe() {} disconnect() {} unobserve() {}
  });
  const host = document.createElement('div');
  host.innerHTML = '<ol data-sonner-toaster><li data-sonner-toast></li></ol>';
  document.body.append(host);
  const stack = host.firstElementChild!;
  let translation = 0;
  stack.getBoundingClientRect = () => new DOMRect(0, translation - parseFloat(host.style.getPropertyValue('--app-toast-clear')), 390, 20);
  const cancel = vi.fn(() => { translation = 0; });
  stack.animate = vi.fn(() => ({ cancel })) as unknown as Element['animate'];
  const bottom = window.innerHeight;
  const composer = region(bottom - 60, bottom);
  const stop = followPhoneToast(host);
  try {
    expect(host.style.getPropertyValue('--app-toast-clear')).toBe('60px');
    composer.getBoundingClientRect = () => new DOMRect(0, bottom - 110, 390, 110);
    composer.dispatchEvent(new CustomEvent('michi:composer-morph', { bubbles: true, detail: { duration: 180 } }));
    expect(stack.animate).toHaveBeenCalledWith([{ translate: '0 50px' }, { translate: '0 0' }], { duration: 180 });
    translation = 20; // Partway through opening, the composer rests again.
    composer.getBoundingClientRect = () => new DOMRect(0, bottom - 60, 390, 60);
    composer.dispatchEvent(new CustomEvent('michi:composer-morph', { bubbles: true, detail: { duration: 180 } }));
    expect(stack.animate).toHaveBeenLastCalledWith([{ translate: '0 -30px' }, { translate: '0 0' }], { duration: 180 });
    composer.getBoundingClientRect = () => new DOMRect(0, bottom - 130, 390, 130);
    notify();
    expect(host.style.getPropertyValue('--app-toast-clear')).toBe('130px');
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(stack.animate).toHaveBeenCalledTimes(2);
  } finally { stop(); vi.unstubAllGlobals(); }
});
