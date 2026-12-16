/**
 * Cleans up a straightened page and turns it in quarter steps. Pure
 * typed-array code; every function returns a new raster and leaves its input
 * alone.
 *
 * The lighting of a handheld photo is uneven (a shadow from the phone, a lamp
 * on one side). `auto` and `gray` estimate the paper's own brightness on a
 * coarse grid (cell means, a max filter so text cells take their paper
 * neighbours' level, then a blur), divide it out and stretch gently, so the
 * paper goes white everywhere and ink stays dark. `bw` thresholds each pixel
 * against its neighbourhood's mean (Bradley, from an integral image), which
 * follows a shadow gradient by construction.
 */
import type { Point, Quad, Raster, ScanFilter } from "./types";
import { orderQuad } from "./detect";

/** Returns a NEW raster (input untouched). "original" may return a copy. */
export function applyFilter(image: Raster, filter: ScanFilter): Raster {
  switch (filter) {
    case "auto": return flatten(image, true);
    case "gray": return flatten(image, false);
    case "bw": return threshold(image);
    default: return { data: new Uint8ClampedArray(image.data), width: image.width, height: image.height };
  }
}

/** Rotates clockwise by quarterTurns × 90° (any integer, negative allowed). New raster. */
export function rotateRaster(image: Raster, quarterTurns: number): Raster {
  const turns = (((Math.round(quarterTurns) % 4) + 4) % 4);
  const { width: w, height: h } = image;
  const src = pixels32(image.data);
  const outW = turns % 2 ? h : w, outH = turns % 2 ? w : h;
  const out = new Uint8ClampedArray(w * h * 4);
  const dst = new Uint32Array(out.buffer);
  if (turns === 0) {
    dst.set(src);
  } else if (turns === 2) {
    const n = w * h;
    for (let i = 0; i < n; i++) dst[n - 1 - i] = src[i];
  } else {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        // Clockwise: (x, y) → (h-1-y, x); counter-clockwise: (x, y) → (y, w-1-x).
        const di = turns === 1 ? x * outW + (h - 1 - y) : (w - 1 - x) * outW + y;
        dst[di] = src[row + x];
      }
    }
  }
  return { data: out, width: outW, height: outH };
}

/** Rotates a quad's points along with rotateRaster for a raster of the given ORIGINAL size, re-ordered tl,tr,br,bl. */
export function rotateQuad(quad: Quad, width: number, height: number, quarterTurns: number): Quad {
  const turns = (((Math.round(quarterTurns) % 4) + 4) % 4);
  const map = (p: Point): Point => {
    switch (turns) {
      case 1: return { x: height - p.y, y: p.x };
      case 2: return { x: width - p.x, y: height - p.y };
      case 3: return { x: p.y, y: width - p.x };
      default: return { x: p.x, y: p.y };
    }
  };
  return orderQuad(quad.map(map));
}

/** The RGBA bytes as one 32-bit word per pixel (copying only when the view
 *  is not 4-byte aligned). Byte order does not matter: words are only moved. */
function pixels32(data: Uint8ClampedArray): Uint32Array {
  if (data.byteOffset % 4 === 0) return new Uint32Array(data.buffer, data.byteOffset, data.length >> 2);
  return new Uint32Array(new Uint8ClampedArray(data).buffer);
}

/** Paper-level map for one or three channels on a coarse grid of `cell`-px
 *  cells: cell means, a max filter (so a cell full of text takes its paper
 *  neighbours' level), then a box blur to keep the division seamless. */
function illumination(image: Raster, channels: 1 | 3, cell: number): { map: Float32Array; mw: number; mh: number } {
  const { data, width: w, height: h } = image;
  const mw = Math.ceil(w / cell), mh = Math.ceil(h / cell);
  const cells = mw * mh;
  const sums = new Float64Array(cells * channels);
  const counts = new Float64Array(cells);
  for (let y = 0; y < h; y++) {
    const crow = ((y / cell) | 0) * mw;
    let i = y * w * 4;
    for (let x = 0; x < w; x++, i += 4) {
      const c = crow + ((x / cell) | 0);
      counts[c]++;
      if (channels === 3) {
        sums[c * 3] += data[i]; sums[c * 3 + 1] += data[i + 1]; sums[c * 3 + 2] += data[i + 2];
      } else {
        sums[c] += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      }
    }
  }
  const map = new Float32Array(cells * channels);
  for (let c = 0; c < cells; c++) {
    for (let k = 0; k < channels; k++) map[c * channels + k] = sums[c * channels + k] / counts[c];
  }
  const radius = 3;
  const dilated = separable(map, mw, mh, channels, radius, Math.max, -Infinity);
  const smooth = separable(dilated, mw, mh, channels, 2, (a, b) => a + b, 0);
  for (let i = 0; i < smooth.length; i++) smooth[i] = Math.max(8, smooth[i]);
  return { map: smooth, mw, mh };
}

/** A separable windowed reduction (max or sum) over a small multi-channel
 *  grid; a sum is turned into a mean over the cells actually in the window. */
function separable(
  src: Float32Array, mw: number, mh: number, ch: number, r: number,
  op: (a: number, b: number) => number, init: number,
): Float32Array {
  const isSum = init === 0;
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < mh; y++) {
    for (let x = 0; x < mw; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(mw - 1, x + r);
      for (let k = 0; k < ch; k++) {
        let acc = init;
        for (let xx = x0; xx <= x1; xx++) acc = op(acc, src[(y * mw + xx) * ch + k]);
        tmp[(y * mw + x) * ch + k] = isSum ? acc / (x1 - x0 + 1) : acc;
      }
    }
  }
  for (let y = 0; y < mh; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(mh - 1, y + r);
    for (let x = 0; x < mw; x++) {
      for (let k = 0; k < ch; k++) {
        let acc = init;
        for (let yy = y0; yy <= y1; yy++) acc = op(acc, tmp[(yy * mw + x) * ch + k]);
        out[(y * mw + x) * ch + k] = isSum ? acc / (y1 - y0 + 1) : acc;
      }
    }
  }
  return out;
}

/** Lighting flattened (paper ≈ 255 after division), then a gentle stretch:
 *  everything at or above `HI` of the paper level is white, the darkest ink
 *  (1st percentile, at most `MAX_LO`) goes to black. */
function flatten(image: Raster, colour: boolean): Raster {
  const { data, width: w, height: h } = image;
  const out = new Uint8ClampedArray(w * h * 4);
  if (w === 0 || h === 0) return { data: out, width: w, height: h };
  const ch = colour ? 3 : 1;
  const cell = Math.max(4, Math.ceil(Math.max(w, h) / 96));
  const { map, mw, mh } = illumination(image, ch, cell);

  // Bilinear weights between cell centres, per column, hoisted out of the loop.
  const cx0 = new Int32Array(w), cx1 = new Int32Array(w), cfx = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    const m = clamp((x + 0.5) / cell - 0.5, 0, mw - 1);
    cx0[x] = Math.floor(m); cx1[x] = Math.min(mw - 1, cx0[x] + 1); cfx[x] = m - cx0[x];
  }
  const rowIll = new Float32Array(mw * ch);
  const rowFor = (y: number) => {
    const m = clamp((y + 0.5) / cell - 0.5, 0, mh - 1);
    const y0 = Math.floor(m), y1 = Math.min(mh - 1, y0 + 1), fy = m - y0;
    for (let i = 0; i < mw * ch; i++) {
      const a = map[y0 * mw * ch + i], b = map[y1 * mw * ch + i];
      rowIll[i] = 255 / (a + (b - a) * fy);
    }
  };

  // Ink level from a sparse sample of the normalised luminance.
  const hist = new Uint32Array(256);
  let n = 0;
  const step = Math.max(1, Math.floor(Math.max(w, h) / 400));
  for (let y = 0; y < h; y += step) {
    rowFor(y);
    for (let x = 0; x < w; x += step) {
      const i = (y * w + x) * 4;
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      let g: number;
      if (colour) {
        const a = cx0[x] * 3, b = cx1[x] * 3, f = cfx[x];
        const il = 0.299 * (rowIll[a] + (rowIll[b] - rowIll[a]) * f)
          + 0.587 * (rowIll[a + 1] + (rowIll[b + 1] - rowIll[a + 1]) * f)
          + 0.114 * (rowIll[a + 2] + (rowIll[b + 2] - rowIll[a + 2]) * f);
        g = lum * il;
      } else {
        g = lum * (rowIll[cx0[x]] + (rowIll[cx1[x]] - rowIll[cx0[x]]) * cfx[x]);
      }
      hist[g >= 255 ? 255 : g | 0]++;
      n++;
    }
  }
  let p1 = 0;
  for (let i = 0, acc = 0; i < 256; i++) {
    acc += hist[i];
    if (acc >= 0.01 * n) { p1 = i; break; }
  }
  const HI = 0.9 * 255, MAX_LO = 80;
  const lo = Math.min(p1, MAX_LO);
  const k = 255 / (HI - lo);

  for (let y = 0; y < h; y++) {
    rowFor(y);
    let i = y * w * 4;
    for (let x = 0; x < w; x++, i += 4) {
      const f = cfx[x];
      if (colour) {
        const a = cx0[x] * 3, b = cx1[x] * 3;
        out[i] = (data[i] * (rowIll[a] + (rowIll[b] - rowIll[a]) * f) - lo) * k;
        out[i + 1] = (data[i + 1] * (rowIll[a + 1] + (rowIll[b + 1] - rowIll[a + 1]) * f) - lo) * k;
        out[i + 2] = (data[i + 2] * (rowIll[a + 2] + (rowIll[b + 2] - rowIll[a + 2]) * f) - lo) * k;
      } else {
        const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        const g = (lum * (rowIll[cx0[x]] + (rowIll[cx1[x]] - rowIll[cx0[x]]) * f) - lo) * k;
        out[i] = g; out[i + 1] = g; out[i + 2] = g;
      }
      out[i + 3] = 255;
    }
  }
  return { data: out, width: w, height: h };
}

/** Bradley's adaptive threshold: black where a pixel is more than `T` darker
 *  than the mean of the window around it (about 1/16 of the long side), from
 *  an integral image so the window size costs nothing. */
function threshold(image: Raster): Raster {
  const { data, width: w, height: h } = image;
  const out = new Uint8ClampedArray(w * h * 4);
  if (w === 0 || h === 0) return { data: out, width: w, height: h };
  const lum = new Uint8Array(w * h);
  for (let p = 0, i = 0; p < w * h; p++, i += 4) {
    lum[p] = (77 * data[i] + 150 * data[i + 1] + 29 * data[i + 2]) >> 8;
  }
  const W1 = w + 1;
  // A Uint32 integral holds 255 × 16.8 M pixels; past that, use doubles.
  const integral = w * h * 255 < 0xffffffff ? new Uint32Array(W1 * (h + 1)) : new Float64Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    for (let x = 0; x < w; x++) {
      rowSum += lum[y * w + x];
      integral[(y + 1) * W1 + x + 1] = integral[y * W1 + x + 1] + rowSum;
    }
  }
  const half = Math.max(4, Math.round(Math.max(w, h) / 32));
  const T = 0.15;
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - half), y1 = Math.min(h - 1, y + half);
    const top = y0 * W1, bot = (y1 + 1) * W1;
    const rows = y1 - y0 + 1;
    let i = y * w * 4;
    for (let x = 0; x < w; x++, i += 4) {
      const x0 = Math.max(0, x - half), x1 = Math.min(w - 1, x + half) + 1;
      const sum = integral[bot + x1] - integral[bot + x0] - integral[top + x1] + integral[top + x0];
      const count = rows * (x1 - x0);
      const v = lum[y * w + x] * count < sum * (1 - T) ? 0 : 255;
      out[i] = v; out[i + 1] = v; out[i + 2] = v; out[i + 3] = 255;
    }
  }
  return { data: out, width: w, height: h };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
