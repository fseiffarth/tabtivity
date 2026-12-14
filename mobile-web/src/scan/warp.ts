/**
 * Straightens the page: maps a quad of the photo onto an upright rectangle
 * with a perspective (homography) transform. Pure typed-array code; it runs
 * on the phone's main thread, so the warp yields to the event loop between
 * row slices and can be aborted.
 *
 * Coordinates are continuous: pixel (i, j) covers [i, i+1] × [j, j+1], so a
 * quad on the frame's outer corners copies the raster exactly.
 */
import type { Point, Quad, Raster } from "./types";

/** The straightened page's pixel size: from the quad's edge lengths (the longer of each opposite pair), scaled down so the long side is at most `maxLongSide`; never upscaled; at least 1×1. */
export function outputSize(quad: Quad, maxLongSide: number): { width: number; height: number } {
  const [tl, tr, br, bl] = quad;
  const w = Math.max(dist(tl, tr), dist(bl, br));
  const h = Math.max(dist(tl, bl), dist(tr, br));
  const long = Math.max(w, h);
  const scale = long > maxLongSide && maxLongSide > 0 ? maxLongSide / long : 1;
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}

/** Perspective-corrects `quad` out of `src` into a new width×height raster (inverse homography, bilinear sampling, opaque alpha). Async only so it can yield to the event loop between row slices (it runs on the phone's main thread): yields about every `sliceMs` (default ~12 ms) of work via a macrotask, and rejects with an AbortError DOMException if `signal` aborts. */
export async function warpPerspective(
  src: Raster,
  quad: Quad,
  size: { width: number; height: number },
  options?: { signal?: AbortSignal; sliceMs?: number },
): Promise<Raster> {
  const signal = options?.signal;
  const sliceMs = options?.sliceMs ?? 12;
  checkAbort(signal);
  const W = Math.max(1, Math.round(size.width)), H = Math.max(1, Math.round(size.height));
  const out = new Uint8ClampedArray(W * H * 4);
  const sd = src.data, sw = src.width, sh = src.height;
  const m = squareToQuad(quad);
  const du = 1 / W;
  const maxX = sw - 1, maxY = sh - 1;
  let sliceStart = now();

  for (let y = 0; y < H; y++) {
    const v = (y + 0.5) / H;
    // Numerators and denominator are linear in u along the row.
    let xn = m.a * (0.5 * du) + m.b * v + m.c;
    let yn = m.d * (0.5 * du) + m.e * v + m.f;
    let dn = m.g * (0.5 * du) + m.h * v + 1;
    const xs = m.a * du, ys = m.d * du, ds = m.g * du;
    let o = y * W * 4;
    for (let x = 0; x < W; x++) {
      const inv = 1 / dn;
      let fx = xn * inv - 0.5, fy = yn * inv - 0.5;
      xn += xs; yn += ys; dn += ds;
      let x0: number, y0: number;
      if (fx <= 0) { x0 = 0; fx = 0; } else if (fx >= maxX) { x0 = maxX; fx = 0; } else { x0 = fx | 0; fx -= x0; }
      if (fy <= 0) { y0 = 0; fy = 0; } else if (fy >= maxY) { y0 = maxY; fy = 0; } else { y0 = fy | 0; fy -= y0; }
      const i00 = (y0 * sw + x0) * 4;
      const i01 = fx > 0 ? i00 + 4 : i00;
      const i10 = fy > 0 ? i00 + sw * 4 : i00;
      const i11 = fx > 0 ? i10 + 4 : i10;
      const w00 = (1 - fx) * (1 - fy), w01 = fx * (1 - fy), w10 = (1 - fx) * fy, w11 = fx * fy;
      out[o] = sd[i00] * w00 + sd[i01] * w01 + sd[i10] * w10 + sd[i11] * w11;
      out[o + 1] = sd[i00 + 1] * w00 + sd[i01 + 1] * w01 + sd[i10 + 1] * w10 + sd[i11 + 1] * w11;
      out[o + 2] = sd[i00 + 2] * w00 + sd[i01 + 2] * w01 + sd[i10 + 2] * w10 + sd[i11 + 2] * w11;
      out[o + 3] = 255;
      o += 4;
    }
    if (y + 1 < H && now() - sliceStart >= sliceMs) {
      await yieldToEventLoop();
      checkAbort(signal);
      sliceStart = now();
    }
  }
  checkAbort(signal);
  return { data: out, width: W, height: H };
}

function dist(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function now(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function checkAbort(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException("The scan warp was aborted", "AbortError");
}

/** A macrotask, so input and paint get their turn between slices. */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** The projective map from the unit square (u, v) onto the quad, with
 *  (0,0)→tl, (1,0)→tr, (1,1)→br, (0,1)→bl (Heckbert's closed form):
 *  x = (a·u + b·v + c) / (g·u + h·v + 1), y = (d·u + e·v + f) / (same). */
function squareToQuad(q: Quad): { a: number; b: number; c: number; d: number; e: number; f: number; g: number; h: number } {
  const [p0, p1, p2, p3] = q;
  const sx = p0.x - p1.x + p2.x - p3.x;
  const sy = p0.y - p1.y + p2.y - p3.y;
  let g = 0, h = 0;
  if (Math.abs(sx) > 1e-12 || Math.abs(sy) > 1e-12) {
    const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dy1 = p1.y - p2.y, dy2 = p3.y - p2.y;
    const den = dx1 * dy2 - dx2 * dy1;
    if (Math.abs(den) > 1e-12) {
      g = (sx * dy2 - dx2 * sy) / den;
      h = (dx1 * sy - sx * dy1) / den;
    }
  }
  return {
    a: p1.x - p0.x + g * p1.x, b: p3.x - p0.x + h * p3.x, c: p0.x,
    d: p1.y - p0.y + g * p1.y, e: p3.y - p0.y + h * p3.y, f: p0.y,
    g, h,
  };
}
