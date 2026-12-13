import { getElectron } from './electronBridge';

/** Copy through the native desktop clipboard, or the web clipboard in browsers and older shells. */
export async function copyText(text: string): Promise<boolean> {
  try {
    const desktop = getElectron();
    if (desktop?.writeClipboardText) return await desktop.writeClipboardText(text);
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Whether this page can put an image on the clipboard at all. */
export function canCopyImage(): boolean {
  return !!getElectron()?.writeClipboardImage || (typeof ClipboardItem !== 'undefined' && typeof navigator !== 'undefined' && !!navigator.clipboard?.write);
}

/** The image as PNG, the one image type every clipboard takes. */
async function asPng(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob;
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    // An SVG without a size of its own has no natural size to draw at.
    canvas.width = image.naturalWidth || 1024;
    canvas.height = image.naturalHeight || 1024;
    canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((png) => (png ? resolve(png) : reject(new Error('Could not encode the image'))), 'image/png');
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Puts an image on the clipboard as PNG and says whether it got there. The
 * blob may still be loading: handing the clipboard a promise keeps the
 * click's permission in browsers that ask for one (Safari).
 */
export async function copyImage(blob: Blob | Promise<Blob>): Promise<boolean> {
  try {
    const desktop = getElectron();
    if (desktop?.writeClipboardImage) {
      const png = await asPng(await blob);
      return await desktop.writeClipboardImage(await png.arrayBuffer());
    }
    if (!canCopyImage()) return false;
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': Promise.resolve(blob).then(asPng) })]);
    return true;
  } catch {
    return false;
  }
}
