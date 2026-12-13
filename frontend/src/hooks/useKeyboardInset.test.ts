import { afterEach, describe, expect, it, vi } from 'vitest';
import { FORM_BAR_PX, keyboardInsetOf, visibleHeightOf } from './useKeyboardInset';

const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1';
const IPAD_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15';

const viewportOf = (height: number, offsetTop = 0, scale = 1) => ({ height, offsetTop, scale }) as VisualViewport;
const userAgent = (value: string) => vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(value);

afterEach(() => vi.restoreAllMocks());

describe('the iPhone form bar', () => {
  it('counts as covered while the keyboard is up', () => {
    userAgent(IPHONE_SAFARI);
    // innerHeight 768 (jsdom): a 300px keyboard, the page not panned yet, then panned 280px.
    expect(FORM_BAR_PX).toBe(52);
    expect(keyboardInsetOf(viewportOf(468))).toBe(352);
    expect(visibleHeightOf(viewportOf(468))).toBe(416);
    expect(keyboardInsetOf(viewportOf(468, 280))).toBe(72);
  });

  it('is not there without a keyboard or under a pinch zoom', () => {
    userAgent(IPHONE_SAFARI);
    expect(keyboardInsetOf(viewportOf(768))).toBe(0);
    expect(visibleHeightOf(viewportOf(768))).toBe(768);
    expect(keyboardInsetOf(viewportOf(384, 100, 2))).toBe(284);
    expect(visibleHeightOf(viewportOf(384, 100, 2))).toBe(384);
  });

  it('belongs to the iPhone only', () => {
    userAgent(IPAD_SAFARI);
    expect(keyboardInsetOf(viewportOf(468))).toBe(300);
    expect(visibleHeightOf(viewportOf(468))).toBe(468);
  });
});
