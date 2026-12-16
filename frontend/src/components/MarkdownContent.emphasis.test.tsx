import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MarkdownContent from './MarkdownContent';
import StreamingMarkdownContent from './terminal/StreamingMarkdownContent';

describe('MarkdownContent CJK emphasis', () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    ['paragraph', '**示例文字可以加粗。**12/10 有人更新了示例文档。', 'p > strong', '示例文字可以加粗。'],
    ['bullet', '- **示例分组 Alpha，不能套用 Beta 的结论。**10/27 已有示例报告。', 'li > strong', '示例分组 Alpha，不能套用 Beta 的结论。'],
    ['numbered item', '1. **反复点击按钮不会重复提交。**第二次点击会被忽略。', 'li > strong', '反复点击按钮不会重复提交。'],
    ['quote', '> **保存的是当前草稿，不是成品。**稍后可以继续编辑。', 'blockquote strong', '保存的是当前草稿，不是成品。'],
    ['table', '| 限制 |\n| --- |\n| **旧格式仍可读取，但新格式更易编辑。**12/6 更新示例。 |', 'td > strong', '旧格式仍可读取，但新格式更易编辑。'],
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
    const prefix = '- **反复点击按钮不会重复提交。';
    const fullText = `${prefix}**第二次点击会被忽略。`;
    const { container, rerender } = render(
      <StreamingMarkdownContent text={prefix} reinterpretStrategy={{ mode: 'fixed', hz: 3 }} />,
    );

    rerender(<StreamingMarkdownContent text={`${prefix}*`} />);
    act(() => vi.advanceTimersByTime(334));
    rerender(<StreamingMarkdownContent text={fullText} />);
    act(() => vi.advanceTimersByTime(334));
    expect(container.querySelector('li > strong')?.textContent).toBe('反复点击按钮不会重复提交。');
    expect(container.textContent?.trim()).toBe('反复点击按钮不会重复提交。第二次点击会被忽略。');

    rerender(<MarkdownContent text={fullText} />);
    expect(container.querySelector('li > strong')?.textContent).toBe('反复点击按钮不会重复提交。');
    expect(container.textContent?.trim()).toBe('反复点击按钮不会重复提交。第二次点击会被忽略。');
  });
});
