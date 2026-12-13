import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as photon from '@silvia-odwyer/photon-node';
import { fitImagesForModel, MODEL_IMAGE_LIMITS, readImageHeader } from '../src/core/imageFit';
import { fitImageBytes } from '../src/core/imageFitEncode';
import { readInlineImages } from '../src/core/attachments';

/** RGBA pixels: `paint(x, y)` gives [r, g, b]. */
function pixels(width: number, height: number, paint: (x: number, y: number) => [number, number, number]): photon.PhotonImage {
  const raw = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = paint(x, y);
      raw.set([r, g, b, 255], (y * width + x) * 4);
    }
  }
  return new photon.PhotonImage(raw, width, height);
}

function png(width: number, height: number, paint: (x: number, y: number) => [number, number, number] = (x, y) => [x % 256, y % 256, 128]): Buffer {
  const image = pixels(width, height, paint);
  try { return Buffer.from(image.get_bytes()); } finally { image.free(); }
}

/** A JPEG whose APP1 EXIF block says orientation `orientation`. */
function jpegWithOrientation(width: number, height: number, orientation: number, paint: (x: number, y: number) => [number, number, number]): Buffer {
  const image = pixels(width, height, paint);
  const jpeg = Buffer.from(image.get_bytes_jpeg(95));
  image.free();
  // Big-endian TIFF, one IFD entry: 0x0112 SHORT 1 = orientation.
  const tiff = Buffer.from([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0]);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 0xff]), body]);
  return Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]);
}

const noise = (): [number, number, number] => [Math.random() * 256 | 0, Math.random() * 256 | 0, Math.random() * 256 | 0];

describe('image fitting', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'image-fit-'));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('reads format, size and orientation from headers', () => {
    assert.deepEqual(readImageHeader(png(3916, 23)), { format: 'png', width: 3916, height: 23, orientation: 1 });
    assert.deepEqual(readImageHeader(jpegWithOrientation(40, 30, 6, noise)), { format: 'jpeg', width: 40, height: 30, orientation: 6 });
    assert.deepEqual(readImageHeader(Buffer.from('GIF89a\x10\x00\x08\x00', 'latin1')), { format: 'gif', width: 16, height: 8, orientation: 1 });
    const vp8x = Buffer.alloc(30);
    vp8x.write('RIFF', 0, 'latin1'); vp8x.write('WEBPVP8X', 8, 'latin1');
    vp8x.writeUIntLE(2999, 24, 3); vp8x.writeUIntLE(1999, 27, 3);
    assert.deepEqual(readImageHeader(vp8x), { format: 'webp', width: 3000, height: 2000, orientation: 1 });
    assert.equal(readImageHeader(Buffer.from('png')), null);
  });

  it('hands a Retina screenshot to the model as a copy within 2000 px and 4.5 MB, reused on the next send', async () => {
    const shot = path.join(dir, 'shot.png');
    fs.writeFileSync(shot, png(3916, 2300));
    const [fitted] = await fitImagesForModel([{ name: 'shot.png', absPath: shot }]);
    assert.equal(path.dirname(fitted.absPath), path.join(dir, '.fit'));
    assert.equal(fitted.name, 'shot.png');
    const bytes = fs.readFileSync(fitted.absPath);
    const header = readImageHeader(bytes);
    assert.deepEqual([header?.width, header?.height], [2000, 1175]);
    assert.ok(Math.ceil(bytes.length / 3) * 4 <= MODEL_IMAGE_LIMITS.maxBase64Bytes);

    const again = await fitImagesForModel([{ name: 'shot.png', absPath: shot }], {
      runner: async () => { throw new Error('a fitted copy is reused, not made again'); },
    });
    assert.equal(again[0].absPath, fitted.absPath);
  });

  it('inlines the fitted copy, not the original', async () => {
    const shot = path.join(dir, 'inline.png');
    fs.writeFileSync(shot, png(2600, 1000));
    const [image] = await readInlineImages([{ name: 'inline.png', absPath: shot }]);
    const header = readImageHeader(Buffer.from(image.data, 'base64'));
    assert.deepEqual([header?.width, header?.height], [2000, 769]);
  });

  it('leaves an image that already fits alone, without starting the worker', async () => {
    const small = path.join(dir, 'small.png');
    fs.writeFileSync(small, png(1200, 800));
    const images = [{ name: 'small.png', absPath: small }, { name: 'notes', absPath: path.join(dir, 'missing.png') }];
    const fitted = await fitImagesForModel(images, { runner: async () => { throw new Error('nothing to fit'); } });
    assert.deepEqual(fitted, images);
  });

  it('sends the original when fitting fails or the turn is cancelled', async () => {
    const shot = path.join(dir, 'fails.png');
    fs.writeFileSync(shot, png(2100, 10));
    const reasons: string[] = [];
    const failed = await fitImagesForModel([{ name: 'fails.png', absPath: shot }], {
      runner: async () => { throw new Error('decoder broke'); },
      onFallback: (_file, reason) => reasons.push(reason),
    });
    assert.equal(failed[0].absPath, shot);
    assert.deepEqual(reasons, ['decoder broke']);

    const controller = new AbortController();
    const cancelled = fitImagesForModel([{ name: 'fails.png', absPath: shot }], {
      signal: controller.signal,
      runner: () => new Promise((resolve) => setTimeout(() => resolve(path.join(dir, 'late.png')), 200)),
      onFallback: () => {},
    });
    setImmediate(() => controller.abort());
    assert.equal((await cancelled)[0].absPath, shot);
  });

  it('lets a send wait for the fit its upload started instead of starting another', async () => {
    const shot = path.join(dir, 'uploaded.png');
    fs.writeFileSync(shot, png(2100, 10));
    let runs = 0;
    const runner = async () => { runs += 1; await new Promise((resolve) => setTimeout(resolve, 50)); return path.join(dir, 'copy.png'); };
    const upload = fitImagesForModel([{ absPath: shot }], { runner });
    const send = await fitImagesForModel([{ absPath: shot }], { runner });
    assert.equal(send[0].absPath, path.join(dir, 'copy.png'));
    assert.equal((await upload)[0].absPath, path.join(dir, 'copy.png'));
    assert.equal(runs, 1);
  });

  it('lowers JPEG quality and then the size until the base64 fits', () => {
    const fitted = fitImageBytes(photon, png(120, 80, noise), { maxEdge: 100, maxBase64Bytes: 2000 });
    const header = readImageHeader(fitted.bytes);
    assert.equal(fitted.ext, '.jpg');
    assert.ok(Math.ceil(fitted.bytes.length / 3) * 4 <= 2000);
    assert.ok(header && header.width <= 100 && header.height < 67);
  });

  it('applies the EXIF orientation, since the copy has none', () => {
    // Stored 64x32, left half red; orientation 6 shows it turned 90° clockwise, red on top.
    const stored = jpegWithOrientation(64, 32, 6, (x) => x < 32 ? [255, 0, 0] : [0, 0, 255]);
    const fitted = fitImageBytes(photon, stored, { maxEdge: 2000, maxBase64Bytes: 1024 * 1024 });
    const image = photon.PhotonImage.new_from_byteslice(fitted.bytes);
    try {
      assert.deepEqual([image.get_width(), image.get_height()], [32, 64]);
      const raw = image.get_raw_pixels();
      const at = (x: number, y: number) => Array.from(raw.subarray((y * 32 + x) * 4, (y * 32 + x) * 4 + 3));
      assert.ok(at(16, 8)[0] > 200 && at(16, 8)[2] < 60, `top is red: ${at(16, 8)}`);
      assert.ok(at(16, 56)[2] > 200 && at(16, 56)[0] < 60, `bottom is blue: ${at(16, 56)}`);
    } finally {
      image.free();
    }
  });
});
