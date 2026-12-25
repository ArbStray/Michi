import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHighlighterCore, type HighlighterCore } from 'shiki/core';
import { cachedHighlight, createCodePlugin, highlightInSlices, type CodeHighlighterPlugin } from './shikiCodePlugin';

vi.mock('shiki/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('shiki/core')>();
  return { ...actual, createHighlighterCore: vi.fn(actual.createHighlighterCore) };
});

type Result = NonNullable<ReturnType<CodeHighlighterPlugin['highlight']>>;

function highlighted(plugin: CodeHighlighterPlugin, code: string, language = 'text'): Promise<Result> {
  return new Promise((resolve) => {
    const cached = plugin.highlight({ code, language, themes: ['github-light', 'github-dark'] }, resolve);
    if (cached) resolve(cached);
  });
}
const stylesOf = (tokens: Result['tokens']) => tokens.map((line) => line.map((token) => [token.content, token.htmlStyle]));
const textOf = (result: Result) => result.tokens.map((line) => line.map((token) => token.content).join('')).join('\n');

describe('createCodePlugin', () => {
  it('gives two blocks that share their length, start and end but differ in between their own tokens', async () => {
    const plugin = createCodePlugin();
    const edge = 'x'.repeat(120);
    const first = await highlighted(plugin, `${edge}\nvalue15 = 10\n${edge}`);
    const second = await highlighted(plugin, `${edge}\nvalue15 = 20\n${edge}`);
    expect(textOf(first)).toContain('value15 = 10');
    expect(textOf(second)).toContain('value15 = 20');
  });
});

describe('highlightInSlices', () => {
  it('colours a file the way one pass does, a comment across slices included, and keeps the result', async () => {
    const lines = Array.from({ length: 60 }, (_, index) => `const value${index} = ${index};`);
    lines.splice(20, 0, '/* opens before a slice ends', ...Array.from({ length: 8 }, () => ' * const notCode = 1;'), ' */');
    const code = lines.join('\n');
    const sliced = await new Promise<Result['tokens']>((resolve) => {
      const all: Result['tokens'] = [];
      highlightInSlices(code, 'ts', ['github-light', 'github-dark'], (run) => {
        all.push(...run);
        if (all.length === lines.length) resolve(all);
      });
    });
    const whole = await highlighted(createCodePlugin(), code, 'ts');
    expect(stylesOf(sliced)).toEqual(stylesOf(whole.tokens));
    expect(cachedHighlight(code, 'ts', ['github-light', 'github-dark'])?.tokens).toEqual(sliced);
  });
});

describe('the highlighter with nothing to colour', () => {
  const created = vi.mocked(createHighlighterCore);
  const lastHighlighter = () => created.mock.results.at(-1)!.value as Promise<HighlighterCore>;

  afterEach(() => { vi.useRealTimers(); });

  it('is released after a while, and the next block gets the same colours from a new one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const plugin = createCodePlugin();
    const colours = async (code: string) => {
      const result = highlighted(plugin, code, 'ts');
      await vi.waitFor(() => expect(cachedHighlight(code, 'ts', ['github-light', 'github-dark'])).toBeDefined());
      return stylesOf((await result).tokens);
    };
    const before = await colours('const first = 1;');
    const held = await lastHighlighter();
    const dispose = vi.spyOn(held, 'dispose');
    const builds = created.mock.calls.length;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(dispose).toHaveBeenCalledOnce();

    const after = await colours('const other = 1;');
    expect(created).toHaveBeenCalledTimes(builds + 1);
    expect(after.flat().map(([, style]) => style)).toEqual(before.flat().map(([, style]) => style));
    expect(new Set(after.flat().map(([, style]) => JSON.stringify(style))).size).toBeGreaterThan(1);
  });

  it('stays while a file is still being coloured', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    void highlighted(createCodePlugin(), 'plain text');
    await vi.waitFor(() => expect(cachedHighlight('plain text', 'text', ['github-light', 'github-dark'])).toBeDefined());
    const dispose = vi.spyOn(await lastHighlighter(), 'dispose');
    await vi.advanceTimersByTimeAsync(599_000);
    const onLines = vi.fn();
    highlightInSlices('value = 1', 'python', ['github-light', 'github-dark'], onLines);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onLines).not.toHaveBeenCalled(); // its grammar is still loading
    expect(dispose).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(onLines).toHaveBeenCalledOnce());
  });
});
