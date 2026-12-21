import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { Worker } from "node:worker_threads";

/**
 * The largest image Michi hands a model. Every runtime receives attached
 * images through readInlineImages (Claude, Kiro, Pi) or fitImagesForModel
 * (Codex, which takes a path), and images a Pi tool returns go through
 * fitImagesForModel too (backend/src/agents/pi/piToolImageFit.ts), so this is
 * the one place the bound is kept.
 *
 * A tool image enters session history and is sent again on every later turn,
 * so one over the provider's edge does not fail a turn: it fails the whole
 * conversation (DeepSeek rejects an image wider or taller than 8192 px).
 *
 * A 3916x2300 Retina screenshot is 7-10 MB as PNG; Codex sends it at its
 * original size, three of them made a 30 MB message, and the provider
 * refused that turn and every compaction after it ("Input is too long"),
 * which left the thread unusable.
 *
 * The values are Pi's (pi-coding-agent utils/image-resize-core): a 2000 px
 * edge, which Claude Code also scales to, and 4.5 MB of base64 so an image
 * stays under Anthropic's 5 MB per-image limit.
 */
export const MODEL_IMAGE_LIMITS = { maxEdge: 2000, maxBase64Bytes: 4.5 * 1024 * 1024 } as const;
export type ModelImageLimits = { maxEdge: number; maxBase64Bytes: number };

/** Bump when the fitting output changes, so cached copies are made again. */
const FIT_VERSION = 1;
const FIT_TIMEOUT_MS = 30_000;
/** Fitted copies live beside their originals (normally the workspace's .attachments/). */
const FIT_DIR = ".fit";

export type ImageFormat = "png" | "jpeg" | "gif" | "webp";
export interface ImageHeader { format: ImageFormat; width: number; height: number; orientation: number }

/** Format, size and EXIF orientation from an image's first bytes, or null when they are not one Michi inlines. */
export function readImageHeader(bytes: Uint8Array): ImageHeader | null {
  const b = bytes;
  const u16 = (at: number) => (b[at] << 8) | b[at + 1];
  const u32 = (at: number) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
  const le16 = (at: number) => b[at] | (b[at + 1] << 8);
  const le24 = (at: number) => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16);
  if (b.length >= 24 && u32(0) === 0x89504e47 && u32(4) === 0x0d0a1a0a) {
    return { format: "png", width: u32(16), height: u32(20), orientation: 1 };
  }
  if (b.length >= 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
    return { format: "gif", width: le16(6), height: le16(8), orientation: 1 };
  }
  if (b.length >= 30 && u32(0) === 0x52494646 && u32(8) === 0x57454250) {
    const chunk = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (chunk === "VP8X") return { format: "webp", width: le24(24) + 1, height: le24(27) + 1, orientation: 1 };
    if (chunk === "VP8L") {
      const bits = (b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24)) >>> 0;
      return { format: "webp", width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1, orientation: 1 };
    }
    if (chunk === "VP8 ") return { format: "webp", width: le16(26) & 0x3fff, height: le16(28) & 0x3fff, orientation: 1 };
    return null;
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let orientation = 1;
    let at = 2;
    while (at + 9 < b.length) {
      if (b[at] !== 0xff) return null;
      const marker = b[at + 1];
      if (marker === 0xff) { at += 1; continue; }
      const length = u16(at + 2);
      if (marker === 0xe1 && u32(at + 4) === 0x45786966 && u16(at + 8) === 0) {
        orientation = exifOrientation(b, at + 10, Math.min(b.length, at + 2 + length));
      }
      // SOF0-SOF15 carry the frame size; C4 (DHT), C8 (JPG) and CC (DAC) are not frames.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { format: "jpeg", width: u16(at + 7), height: u16(at + 5), orientation };
      }
      at += 2 + length;
    }
    return null;
  }
  return null;
}

/** Orientation tag (0x0112) of the TIFF block at `start`, 1 when absent or unreadable. */
function exifOrientation(b: Uint8Array, start: number, end: number): number {
  if (start + 8 > end) return 1;
  const little = b[start] === 0x49 && b[start + 1] === 0x49;
  const r16 = (at: number) => little ? b[at] | (b[at + 1] << 8) : (b[at] << 8) | b[at + 1];
  const r32 = (at: number) => (little
    ? b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)
    : (b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
  const ifd = start + r32(start + 4);
  if (ifd + 2 > end) return 1;
  const count = r16(ifd);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > end) return 1;
    if (r16(entry) === 0x0112) {
      const value = r16(entry + 8);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

/** Whether a model can take the file as it is. */
export function fitsModelLimits(header: ImageHeader, fileBytes: number, limits: ModelImageLimits = MODEL_IMAGE_LIMITS): boolean {
  return Math.max(header.width, header.height) <= limits.maxEdge
    && Math.ceil(fileBytes / 3) * 4 <= limits.maxBase64Bytes;
}

export interface FitImageJob { source: string; destination: string; limits: ModelImageLimits }
export type FitImageReply = { path: string } | { error: string };

/** Fits one image off the event loop (a screenshot takes over a second) and resolves with the copy's path. */
export type FitImageRunner = (job: FitImageJob, timeoutMs: number) => Promise<string>;

export interface FitImagesOptions {
  signal?: AbortSignal;
  limits?: ModelImageLimits;
  timeoutMs?: number;
  /** Tests replace the worker. */
  runner?: FitImageRunner;
  /** Told when an image goes to the model as it is because it could not be fitted. Default: a warning, except for a cancelled turn. */
  onFallback?: (absPath: string, reason: string) => void;
}

/** Fits in progress by copy, so a send waits for the fit its upload started instead of starting another. */
const inflight = new Map<string, Promise<string>>();

/**
 * The same images, each one over the limits replaced by a copy that fits.
 * An image that cannot be fitted (unreadable, undecodable, a timeout or a
 * cancelled turn) is kept as it is, which is what every runtime sent before.
 * Uploads call it without waiting, so the copy is usually ready by the send.
 */
export function fitImagesForModel<T extends { absPath: string }>(images: readonly T[], options: FitImagesOptions = {}): Promise<T[]> {
  return Promise.all(images.map((image) => fitImage(image, options)));
}

async function fitImage<T extends { absPath: string }>(image: T, options: FitImagesOptions): Promise<T> {
  const fallback = (error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);
    if (options.onFallback) options.onFallback(image.absPath, reason);
    // A cancelled turn is not a failure; anything else would otherwise go unseen.
    else if (!options.signal?.aborted) console.warn(`[imageFit] ${path.basename(image.absPath)} goes to the model unfitted: ${reason}`);
    return image;
  };
  let job: FitImageJob | string | null;
  try {
    job = await planFit(image.absPath, options.limits ?? MODEL_IMAGE_LIMITS);
  } catch {
    // Gone or unreadable: the caller skips it when it reads the file, as before.
    return image;
  }
  if (job === null) return image;
  if (typeof job === "string") return { ...image, absPath: job };
  const destination = job.destination;
  let running = inflight.get(destination);
  if (!running) {
    running = (options.runner ?? runInWorker)(job, options.timeoutMs ?? FIT_TIMEOUT_MS)
      .finally(() => inflight.delete(destination));
    inflight.set(destination, running);
  }
  try {
    return { ...image, absPath: await untilAborted(running, options.signal) };
  } catch (error) {
    return fallback(error);
  }
}

/** null when the file can go as it is, the cached copy's path, or the job that makes one. */
async function planFit(file: string, limits: ModelImageLimits): Promise<FitImageJob | string | null> {
  const stat = await fs.promises.stat(file);
  const header = readImageHeader(await readHead(file));
  if (!header || fitsModelLimits(header, stat.size, limits)) return null;
  const key = createHash("sha256")
    .update(`${FIT_VERSION}\0${limits.maxEdge}\0${limits.maxBase64Bytes}\0${await fs.promises.realpath(file)}\0${stat.size}\0${stat.mtimeMs}`)
    .digest("hex").slice(0, 32);
  const destination = path.join(path.dirname(file), FIT_DIR, key);
  return [".png", ".jpg"].map((ext) => destination + ext).find((copy) => fs.existsSync(copy))
    ?? { source: file, destination, limits };
}

/** The fit, or a rejection once the turn is cancelled; the fit itself goes on so the next send can use it. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new Error("image fitting stopped"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("image fitting stopped"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** Enough of the file for readImageHeader: a JPEG's frame size can follow a large EXIF block. */
async function readHead(file: string): Promise<Uint8Array> {
  const handle = await fs.promises.open(file, "r");
  try {
    const head = Buffer.alloc(256 * 1024);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    return head.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** imageFitWorker beside this module: .ts under ts-node, .js in a build (Michi's dist/ or the package's). */
function workerEntry(): { file: string; execArgv?: string[] } {
  const source = __filename.endsWith(".ts");
  const file = path.join(__dirname, source ? "imageFitWorker.ts" : "imageFitWorker.js");
  return source ? { file, execArgv: ["--require", "ts-node/register/transpile-only"] } : { file };
}

/**
 * One worker per image. Photon's resize does not speed up side by side in
 * one process (three screenshots took 5.8 s together, 1.7 s each alone),
 * so there is no pool to size.
 */
const runInWorker: FitImageRunner = (job, timeoutMs) => new Promise((resolve, reject) => {
  const entry = workerEntry();
  const worker = new Worker(entry.file, entry.execArgv ? { execArgv: entry.execArgv } : {});
  let done = false;
  const finish = (result: string | Error) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    void worker.terminate();
    if (typeof result === "string") resolve(result); else reject(result);
  };
  const timer = setTimeout(() => finish(new Error(`image fitting took over ${timeoutMs / 1000} s`)), timeoutMs);
  worker.on("message", (reply: FitImageReply) => finish("path" in reply ? reply.path : new Error(reply.error)));
  worker.once("error", (error) => finish(error));
  worker.once("exit", (code) => finish(new Error(`image fit worker exited (${code})`)));
  worker.postMessage(job);
});
