import type * as Photon from "@silvia-odwyer/photon-node";
import { readImageHeader, type ModelImageLimits } from "./imageFit";

type PhotonModule = typeof Photon;
type PhotonImage = Photon.PhotonImage;

const JPEG_QUALITY = 80;
const LOWER_JPEG_QUALITIES = [70, 55, 40];

/**
 * Re-encode an image so its long edge and its base64 fit `limits`, following
 * pi-coding-agent's resizeImageInProcess: scale to the edge with Lanczos3,
 * keep the smaller of PNG and JPEG 80, then lower JPEG quality, then shrink
 * by a quarter until one fits. The EXIF orientation is applied, since the copy carries no EXIF.
 */
export function fitImageBytes(photon: PhotonModule, bytes: Uint8Array, limits: ModelImageLimits): { bytes: Uint8Array; ext: ".png" | ".jpg" } {
  const header = readImageHeader(bytes);
  if (!header) throw new Error("not a PNG, JPEG, GIF or WebP image");
  const swaps = header.orientation >= 5;
  const source = photon.PhotonImage.new_from_byteslice(bytes);
  try {
    // Sizes as displayed, after the orientation.
    const shownWidth = swaps ? source.get_height() : source.get_width();
    const shownHeight = swaps ? source.get_width() : source.get_height();
    const scale = Math.min(1, limits.maxEdge / Math.max(shownWidth, shownHeight));
    let width = Math.max(1, Math.round(shownWidth * scale));
    let height = Math.max(1, Math.round(shownHeight * scale));
    for (;;) {
      const resized = photon.resize(source, swaps ? height : width, swaps ? width : height, photon.SamplingFilter.Lanczos3);
      const shown = orient(photon, resized, header.orientation);
      try {
        const fits = (candidate: Uint8Array) => Math.ceil(candidate.length / 3) * 4 <= limits.maxBase64Bytes;
        const png = { bytes: shown.get_bytes(), ext: ".png" as const };
        const jpeg = { bytes: shown.get_bytes_jpeg(JPEG_QUALITY), ext: ".jpg" as const };
        const smaller = jpeg.bytes.length < png.bytes.length ? jpeg : png;
        if (fits(smaller.bytes)) return smaller;
        // Each JPEG encode of a 2000 px image takes about 0.2 s, so lower qualities are tried only when needed.
        for (const quality of LOWER_JPEG_QUALITIES) {
          const lower = shown.get_bytes_jpeg(quality);
          if (fits(lower)) return { bytes: lower, ext: ".jpg" };
        }
      } finally {
        if (shown !== resized) shown.free();
        resized.free();
      }
      if (width <= 16 || height <= 16) throw new Error("image does not fit at any size");
      width = Math.floor(width * 0.75);
      height = Math.floor(height * 0.75);
    }
  } finally {
    source.free();
  }
}

/** The image as EXIF orientation `orientation` says to show it; a new image unless it is 1. */
function orient(photon: PhotonModule, image: PhotonImage, orientation: number): PhotonImage {
  if (orientation <= 1 || orientation > 8) return image;
  const w = image.get_width();
  const h = image.get_height();
  const src = image.get_raw_pixels();
  const swaps = orientation >= 5;
  const outWidth = swaps ? h : w;
  const outHeight = swaps ? w : h;
  const dst = new Uint8Array(src.length);
  for (let y = 0; y < outHeight; y++) {
    for (let x = 0; x < outWidth; x++) {
      // Where the shown pixel (x, y) is in the stored image.
      let sx: number;
      let sy: number;
      switch (orientation) {
        case 2: sx = w - 1 - x; sy = y; break;
        case 3: sx = w - 1 - x; sy = h - 1 - y; break;
        case 4: sx = x; sy = h - 1 - y; break;
        case 5: sx = y; sy = x; break;
        case 6: sx = y; sy = h - 1 - x; break;
        case 7: sx = w - 1 - y; sy = h - 1 - x; break;
        default: sx = w - 1 - y; sy = x; break;
      }
      const from = (sy * w + sx) * 4;
      const to = (y * outWidth + x) * 4;
      dst[to] = src[from];
      dst[to + 1] = src[from + 1];
      dst[to + 2] = src[from + 2];
      dst[to + 3] = src[from + 3];
    }
  }
  return new photon.PhotonImage(dst, outWidth, outHeight);
}
