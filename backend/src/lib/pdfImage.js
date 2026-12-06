import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
let codecs;
function imageCodecs() {
  if (codecs === undefined) {
    try {
      // These codecs already ship with pdf-lib and escpos in the locked tree.
      // If that dependency tree changes, retain the original lossless PNG.
      const upngModule = require('@pdf-lib/upng');
      const upng = upngModule.default || upngModule;
      const jpeg = require('jpeg-js');
      codecs = { upng, jpeg };
    } catch { codecs = null; }
  }
  return codecs;
}

function flattenOnWhite(rgba) {
  for (let p = 0; p < rgba.length; p += 4) {
    const alpha = rgba[p + 3];
    if (alpha < 255) {
      for (let channel = 0; channel < 3; channel++) {
        rgba[p + channel] = Math.round((rgba[p + channel] * alpha + 255 * (255 - alpha)) / 255);
      }
      rgba[p + 3] = 255;
    }
  }
}

function resizeRgba(source, width, height, maxDimension) {
  const scale = Math.min(1, maxDimension / Math.max(width, height));
  if (scale === 1) return { data: source, width, height };
  const outputWidth = Math.max(1, Math.round(width * scale));
  const outputHeight = Math.max(1, Math.round(height * scale));
  const data = new Uint8Array(outputWidth * outputHeight * 4);
  // Bilinear interpolation keeps document edges smooth without stretching.
  for (let y = 0; y < outputHeight; y++) {
    const sourceY = Math.max(0, Math.min(height - 1, (y + 0.5) * height / outputHeight - 0.5));
    const y0 = Math.floor(sourceY), y1 = Math.min(height - 1, y0 + 1), fy = sourceY - y0;
    for (let x = 0; x < outputWidth; x++) {
      const sourceX = Math.max(0, Math.min(width - 1, (x + 0.5) * width / outputWidth - 0.5));
      const x0 = Math.floor(sourceX), x1 = Math.min(width - 1, x0 + 1), fx = sourceX - x0;
      const offset = (y * outputWidth + x) * 4;
      const a = (y0 * width + x0) * 4, b = (y0 * width + x1) * 4;
      const c = (y1 * width + x0) * 4, d = (y1 * width + x1) * 4;
      for (let channel = 0; channel < 3; channel++) {
        const top = source[a + channel] * (1 - fx) + source[b + channel] * fx;
        const bottom = source[c + channel] * (1 - fx) + source[d + channel] * fx;
        data[offset + channel] = Math.round(top * (1 - fy) + bottom * fy);
      }
      data[offset + 3] = 255;
    }
  }
  return { data, width: outputWidth, height: outputHeight };
}

// For derived annex/map pages only. Never pass signatures to this helper.
// Original uploads and already signed PDF bytes remain outside this path.
export function preparePngForPdf(input, { maxDimension = 2000, quality = 90, minBytes = 500 * 1024 } = {}) {
  const original = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const unchanged = { bytes: original, format: 'png', optimized: false };
  if (original.length < minBytes || !original.subarray(0, 8).equals(pngSignature)) return unchanged;
  const codec = imageCodecs();
  if (!codec) return unchanged;
  try {
    const png = codec.upng.decode(original.buffer.slice(original.byteOffset, original.byteOffset + original.byteLength));
    const rgba = new Uint8Array(codec.upng.toRGBA8(png)[0]);
    flattenOnWhite(rgba);
    const resized = resizeRgba(rgba, png.width, png.height, maxDimension);
    const candidate = Buffer.from(codec.jpeg.encode(resized, quality).data);
    if (candidate.length >= original.length * 0.9) return unchanged;
    return { bytes: candidate, format: 'jpeg', optimized: true };
  } catch {
    // Optimization is optional. The normal PDF embed still validates the PNG
    // and reports an invalid attachment through the existing error handling.
    return unchanged;
  }
}
