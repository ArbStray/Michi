import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MarkdownContent from './MarkdownContent';
import StreamingMarkdownContent from './terminal/StreamingMarkdownContent';

describe('MarkdownContent CJK emphasis', () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    ['paragraph', '**免费试用不算付费。**12/10 有人遇到强制四周试用。', 'p > strong', '免费试用不算付费。'],
    ['bullet', '- **金卡 Uber One offer，不能套用白金的结论。**10/27 已有明确报告。', 'li > strong', '金卡 Uber One offer，不能套用白金的结论。'],
    ['numbered item', '1. **反复退会员不是无限可用。**有人第二次就被拒。', 'li > strong', '反复退会员不是无限可用。'],
    ['quote', '> **存下的是 Uber 余额，不是现金。**你在日本。', 'blockquote strong', '存下的是 Uber 余额，不是现金。'],
    ['table', '| 限制 |\n| --- |\n| **旧方法仍有人成功，但近期容易卡住。**12/6 有人失败。 |', 'td > strong', '旧方法仍有人成功，但近期容易卡住。'],
    ['Japanese', '**句読点を含む強調。**次の文。', 'p > strong', '句読点を含む強調。'],
    ['Korean', '**괄호를 포함한 강조(문장)**다음 문장.', 'p > strong', '괄호를 포함한 강조(문장)'],
  ])('renders %s emphasis without an opt-in profile', (_name, text, selector, expected) => {
    const { container } = render(<MarkdownContent text={text} />);

    expect(container.querySelector(selector)?.textContent).toBe(expected);
    expect(container.textContent).not.toContain('**');
  });

  it('preserves nested links and emphasis without interpreting code or escaped markers', () => {
    const { container } = render(
      <MarkdownContent text={'**结论含[链接](https://example.com)和*强调*。**后文。\n\n`**代码。**后文`\n\n\\*\\*字面星号。\\*\\*后文\n\n```text\n**代码块。**后文\n```'} />,
    );

    expect(container.querySelector('strong')?.textContent).toBe('结论含链接和强调。');
    expect(container.querySelector('strong a')?.getAttribute('href')).toBe('https://example.com');
    expect(container.querySelector('strong em')?.textContent).toBe('强调');
    expect(container.querySelector('p > code')?.textContent).toBe('**代码。**后文');
    expect(container.querySelector('pre code')?.textContent).toContain('**代码块。**后文');
    expect(container.textContent).toContain('**字面星号。**后文');
    expect(container.querySelectorAll('strong')).toHaveLength(1);
  });

  it('keeps emphasis when a closing marker arrives in chunks and the answer settles', () => {
    vi.useFakeTimers();
    const prefix = '- **反复退会员不是无限可用。';
    const fullText = `${prefix}**有人第二次就被拒。`;
    const { container, rerender } = render(
      <StreamingMarkdownContent text={prefix} reinterpretStrategy={{ mode: 'fixed', hz: 3 }} />,
    );

    rerender(<StreamingMarkdownContent text={`${prefix}*`} />);
    act(() => vi.advanceTimersByTime(334));
    rerender(<StreamingMarkdownContent text={fullText} />);
    act(() => vi.advanceTimersByTime(334));
    expect(container.querySelector('li > strong')?.textContent).toBe('反复退会员不是无限可用。');
    expect(container.textContent?.trim()).toBe('反复退会员不是无限可用。有人第二次就被拒。');

    rerender(<MarkdownContent text={fullText} />);
    expect(container.querySelector('li > strong')?.textContent).toBe('反复退会员不是无限可用。');
    expect(container.textContent?.trim()).toBe('反复退会员不是无限可用。有人第二次就被拒。');
  });
});
