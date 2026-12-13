import { afterEach, describe, expect, it, vi } from 'vitest';
import { canCopyImage, copyImage, copyText } from './clipboard';

afterEach(() => { vi.unstubAllGlobals(); });

describe('copyText', () => {
  it('copies through the desktop shell even when Chromium refuses the write', async () => {
    const writeClipboardText = vi.fn().mockResolvedValue(true);
    const writeText = vi.fn().mockRejectedValue(new Error('Write permission denied'));
    vi.stubGlobal('window', { electron: { writeClipboardText } });
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await expect(copyText('First line\n第二行')).resolves.toBe(true);
    expect(writeClipboardText).toHaveBeenCalledWith('First line\n第二行');
    expect(writeText).not.toHaveBeenCalled();
  });

  it('reports failure when the native clipboard refuses the write', async () => {
    const writeClipboardText = vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('Clipboard unavailable'));
    vi.stubGlobal('window', { electron: { writeClipboardText } });
    await expect(copyText('hello')).resolves.toBe(false);
    await expect(copyText('hello')).resolves.toBe(false);
    expect(writeClipboardText).toHaveBeenCalledTimes(2);
  });

  it('is true once the write lands', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await expect(copyText('hello')).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith('hello');
  });

  it('is false without a clipboard API, as on a plain-http remote origin', async () => {
    vi.stubGlobal('navigator', {});
    await expect(copyText('hello')).resolves.toBe(false);
  });

  it('is false when the write is refused or throws', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    await expect(copyText('hello')).resolves.toBe(false);
    vi.stubGlobal('navigator', { clipboard: { writeText: () => { throw new TypeError('no'); } } });
    await expect(copyText('hello')).resolves.toBe(false);
  });
});

describe('copyImage', () => {
  it('writes PNG bytes to the desktop clipboard even without a web clipboard', async () => {
    const writeClipboardImage = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    vi.stubGlobal('window', { electron: { writeClipboardImage } });
    vi.stubGlobal('navigator', {});
    const bytes = new Uint8Array([137, 80, 78, 71]);
    const png = new Blob([bytes], { type: 'image/png' });
    expect(canCopyImage()).toBe(true);
    await expect(copyImage(Promise.resolve(png))).resolves.toBe(true);
    expect(writeClipboardImage).toHaveBeenCalledWith(bytes.buffer);
    await expect(copyImage(png)).resolves.toBe(false);
  });
});
