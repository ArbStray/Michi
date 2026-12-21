import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fitImagesForModel, fitsModelLimits, MODEL_IMAGE_LIMITS, readImageHeader } from 'michi-runtime/internal/core/imageFit';

/**
 * Fits the images a pi tool returns (Michi's read tool, MCP screenshots) to
 * MODEL_IMAGE_LIMITS as they enter session history. Attachments are fitted the
 * same way before the turn; a tool image over the provider's edge goes into
 * history untouched and the provider then rejects the whole conversation
 * (DeepSeek: 8192 px each edge, and a 390-wide full-page screenshot is
 * 10804 px tall), every turn after it included.
 *
 * Returns `content` itself when no image needed fitting; `cacheDir` is asked
 * for only when one does.
 */
export async function fitToolResultImages(content: any[], cacheDir: () => string, signal?: AbortSignal): Promise<any[]> {
  const oversized = content.map(overLimitBytes);
  if (!oversized.some(Boolean)) return content;
  const fitted = await Promise.all(content.map(async (block, index) => {
    const bytes = oversized[index];
    if (!bytes) return block;
    try {
      const copy = await fitBytes(bytes, cacheDir(), signal);
      return copy ? { ...block, data: copy.data, mimeType: copy.mimeType } : block;
    } catch {
      // A cancelled turn or an undecodable image: keep the block as it was.
      return block;
    }
  }));
  return fitted.some((block, index) => block !== content[index]) ? fitted : content;
}

/** The image's bytes when it is over MODEL_IMAGE_LIMITS, else null. */
function overLimitBytes(block: any): Buffer | null {
  if (block?.type !== 'image' || typeof block.data !== 'string') return null;
  const bytes = Buffer.from(block.data, 'base64');
  const header = readImageHeader(bytes);
  return header && !fitsModelLimits(header, bytes.length) ? bytes : null;
}

/** The fitted copy's bytes; null when it could not be fitted and is sent as it is. */
async function fitBytes(bytes: Buffer, cacheDir: string, signal?: AbortSignal): Promise<{ data: string; mimeType: string } | null> {
  // The source copy is named by its content, so a second read hits the fit cache.
  const source = path.join(cacheDir, createHash('sha256').update(bytes).digest('hex'));
  if (!fs.existsSync(source)) {
    await fs.promises.mkdir(cacheDir, { recursive: true });
    await fs.promises.writeFile(source, bytes).catch(() => undefined);
  }
  const [fitted] = await fitImagesForModel([{ absPath: source }], { signal, limits: MODEL_IMAGE_LIMITS });
  if (fitted.absPath === source) return null;
  const out = await fs.promises.readFile(fitted.absPath);
  const ext = path.extname(fitted.absPath).slice(1).toLowerCase();
  return { data: out.toString('base64'), mimeType: ext === 'jpg' ? 'image/jpeg' : `image/${ext}` };
}
