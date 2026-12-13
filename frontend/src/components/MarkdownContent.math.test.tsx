import { render, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import MarkdownContent from './MarkdownContent';

// rehype-katex is loaded lazily (dynamic import in an effect), so assertions
// about rendered math must waitFor the `.katex` output to appear.
describe('MarkdownContent math', () => {
  it('keeps cold math in its paragraph and remounts typeset math in the first frame', async () => {
    const text = 'Mass is $m$. Then energy is $E$.';
    const cold = render(<MarkdownContent text={text} />);
    expect(cold.container.querySelector('p .math-pending')?.textContent).toBe('m');
    expect(cold.container.querySelector('[data-michi-code-block]')).toBeNull();
    await waitFor(() => expect(cold.container.querySelector('.katex.math-arriving')).not.toBeNull());
    cold.unmount();
    const warm = render(<MarkdownContent text={text} />);
    expect(warm.container.querySelectorAll('.katex')).toHaveLength(2);
    expect(warm.container.querySelector('.math-arriving')).toBeNull();
  });

  it('reverts leaked ${…} template interpolations to text, not math', async () => {
    // Two `$` from a JS template literal pair up in remark-math; the trailing
    // $x^2$ guarantees katex loads, and the interpolation must survive as text.
    const { container } = render(
      <MarkdownContent text={'use ${API_BASE_URL}/workspaces/${id}/watch/stream, see $x^2$'} />,
    );
    await waitFor(() => expect(container.querySelectorAll('.katex')).toHaveLength(1));
    expect(container.textContent).toContain('${API_BASE_URL}/workspaces/${id}/watch/stream');
  });

  it('keeps math intact under tail-reveal streaming', async () => {
    const { container } = render(
      <MarkdownContent text={'$$E = mc^2$$'} revealTailChars={8} />,
    );
    await waitFor(() => expect(container.querySelector('.katex')).toBeTruthy());
    const katex = container.querySelector('.katex')!;
    // reveal must not inject its per-char spans inside katex output
    expect(katex.querySelector('.stream-token-reveal')).toBeNull();
  });

  it('leaves URLs inside a formula unlinked', async () => {
    const { container } = render(
      <MarkdownContent text={'$\\text{see www.example.com or https://example.org/x}$'} />,
    );
    await waitFor(() => expect(container.querySelector('.katex')).toBeTruthy());
    expect(container.querySelector('.katex')!.textContent).toContain('www.example.com');
    expect(container.querySelector('.katex a')).toBeNull();
  });
});
