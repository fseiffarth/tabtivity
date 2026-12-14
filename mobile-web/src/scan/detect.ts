/**
 * Finds the sheet of paper in a camera photo: pure typed-array code, no DOM.
 *
 * The photo is shrunk to about 360 px on its long side and turned into one
 * "paper-likeness" channel (half luma, half the darkest of R/G/B, so a white
 * sheet stands out from a brown desk as well as from a dark one). Two
 * independent readers then look for the page:
 *
 * - Lines: Sobel gradients vote into a Hough accumulator (each edge pixel only
 *   near its own gradient direction, weighted by strength); the strongest
 *   distinct lines, plus the four frame borders for a sheet that runs off the
 *   photo, are combined into quads from two roughly-opposite pairs. A quad is
 *   scored by how much of each side actually has an edge with the page on the
 *   inside brighter than the outside, read in O(1) per side from per-line
 *   prefix sums. Text on the page gives lines too, but a quad built on them
 *   has sides with the wrong polarity or poor coverage and less perimeter, so
 *   the outline wins. The best quad's sides are then refitted to sub-pixel
 *   edge positions.
 * - Brightness: Otsu threshold, the largest bright component, its convex hull
 *   and the largest quad inscribed in it, kept only when the component really
 *   is quad-shaped. It confirms the line reader and stands in when the line
 *   reader found nothing.
 *
 * A wrong confident quad is worse than none (the view then shows
 * `defaultQuad` and the user drags the corners), so every stage rejects
 * rather than guesses.
 */
import type { Point, Quad, Raster } from "./types";

/** Long side the detector works at; inputs up to `MAX_DIRECT` are used as is. */
const WORK_LONG_SIDE = 360;
const MAX_DIRECT = 400;
/** Hough lines kept as quad candidates. */
const MAX_LINES = 30;
const DEG = Math.PI / 180;
/** Outward distance (working px) at which a page edge's outside must still be dark. */
const FAR = 7;

/** Finds the page in a photo. Accepts any size; works internally on a copy
 *  downscaled to about 320–400 px on the long side. The quad is returned in
 *  the INPUT raster's pixel coordinates. `confidence` is 0..1. null when no
 *  plausible page was found. */
export function detectDocument(image: Raster): { quad: Quad; confidence: number } | null {
  if (image.width < 8 || image.height < 8) return null;
  const work = toWorkGray(image);
  const { w, h } = work;
  const gray = blur9(work.gray, w, h);
  const sigma = noiseSigma(gray, w, h);
  const otsu = otsuThreshold(gray);

  const fromLines = detectByLines(gray, w, h, sigma, otsu);
  const fromBlob = otsu === null ? null : detectByBrightness(gray, w, h, otsu);

  let pick: { quad: Point[]; confidence: number } | null = null;
  if (fromLines && fromBlob && quadsAgree(fromLines.quad, fromBlob.quad, 0.04 * Math.max(w, h))) {
    pick = { quad: fromLines.quad, confidence: Math.min(1, fromLines.confidence + 0.2) };
  } else if (fromLines && fromLines.confidence >= 0.3) {
    pick = fromLines;
  } else if (fromBlob && fromBlob.confidence >= 0.5) {
    pick = { quad: fromBlob.quad, confidence: fromBlob.confidence * 0.7 };
  }
  if (!pick) return null;

  const W = image.width, H = image.height;
  const quad = orderQuad(pick.quad.map((p) => ({
    x: clamp((p.x + 0.5) * work.sx, 0, W),
    y: clamp((p.y + 0.5) * work.sy, 0, H),
  })));
  if (!isUsableQuad(quad, W, H)) return null;
  return { quad, confidence: Math.round(pick.confidence * 100) / 100 };
}

/** The quad shown when detection found nothing: the frame inset by ~6 %. */
export function defaultQuad(width: number, height: number): Quad {
  const ix = width * 0.06, iy = height * 0.06;
  return [
    { x: ix, y: iy },
    { x: width - ix, y: iy },
    { x: width - ix, y: height - iy },
    { x: ix, y: height - iy },
  ];
}

/** Any four points → tl, tr, br, bl order. */
export function orderQuad(points: readonly Point[]): Quad {
  if (points.length < 4) throw new RangeError("orderQuad needs four points");
  const pts = points.slice(0, 4);
  const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) / 4;
  const cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) / 4;
  // With y pointing down, increasing atan2 runs clockwise on screen:
  // top-left, top-right, bottom-right, bottom-left.
  const sorted = pts
    .map((p) => ({ p, a: Math.atan2(p.y - cy, p.x - cx) }))
    .sort((a, b) => a.a - b.a)
    .map((e) => e.p);
  let start = 0;
  for (let i = 1; i < 4; i++) {
    if (sorted[i].x + sorted[i].y < sorted[start].x + sorted[start].y) start = i;
  }
  const at = (k: number): Point => ({ x: sorted[(start + k) % 4].x, y: sorted[(start + k) % 4].y });
  return [at(0), at(1), at(2), at(3)];
}

/** Convex, not self-crossing, corners inside the raster (small tolerance), area at least ~5 % of the frame. */
export function isUsableQuad(quad: Quad, width: number, height: number): boolean {
  if (!(width > 0 && height > 0)) return false;
  const tol = 0.02 * Math.max(width, height) + 1;
  for (const p of quad) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
    if (p.x < -tol || p.y < -tol || p.x > width + tol || p.y > height + tol) return false;
  }
  if (!isConvex(quad)) return false;
  return polygonArea(quad) >= 0.05 * width * height;
}

// ---------------------------------------------------------------------------
// Shared geometry

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

/** Every turn the same way, none straight: convex and not self-crossing
 *  (for four points a bow-tie always turns both ways). */
function isConvex(q: readonly Point[]): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-9) return false;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

function polygonArea(q: readonly Point[]): number {
  let a = 0;
  for (let i = 0; i < q.length; i++) {
    const p = q[i], n = q[(i + 1) % q.length];
    a += p.x * n.y - n.x * p.y;
  }
  return Math.abs(a) / 2;
}

/** Corner by corner after ordering, no corner further apart than `tol`. */
function quadsAgree(a: readonly Point[], b: readonly Point[], tol: number): boolean {
  const qa = orderQuad(a), qb = orderQuad(b);
  for (let i = 0; i < 4; i++) {
    if (Math.hypot(qa[i].x - qb[i].x, qa[i].y - qb[i].y) > tol) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Preparing the working image

interface WorkGray { gray: Float32Array; w: number; h: number; sx: number; sy: number }

/** Box-sampled downscale to the working size, in the paper-likeness channel.
 *  Large inputs are sampled on a sparse grid inside each block, so a 12 MP
 *  photo costs a few hundred thousand reads, not twelve million. */
function toWorkGray(image: Raster): WorkGray {
  const { data, width: W, height: H } = image;
  const long = Math.max(W, H);
  const f = long > MAX_DIRECT ? long / WORK_LONG_SIDE : 1;
  const w = Math.max(1, Math.round(W / f)), h = Math.max(1, Math.round(H / f));
  const sx = W / w, sy = H / h;
  const S = f > 1 ? Math.min(4, Math.ceil(f)) : 1;
  const colOff = new Int32Array(w * S);
  for (let x = 0; x < w; x++) {
    for (let k = 0; k < S; k++) colOff[x * S + k] = Math.min(W - 1, Math.floor((x + (k + 0.5) / S) * sx)) * 4;
  }
  const rowOff = new Int32Array(h * S);
  for (let y = 0; y < h; y++) {
    for (let k = 0; k < S; k++) rowOff[y * S + k] = Math.min(H - 1, Math.floor((y + (k + 0.5) / S) * sy)) * W * 4;
  }
  const gray = new Float32Array(w * h);
  if (S === 1 && w === W && h === H) {
    for (let p = 0, i = 0; p < w * h; p++, i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
      gray[p] = 0.1495 * r + 0.2935 * g + 0.057 * b + 0.5 * mn;
    }
    return { gray, w, h, sx, sy };
  }
  const inv = 1 / (S * S);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let ky = 0; ky < S; ky++) {
        const ro = rowOff[y * S + ky];
        for (let kx = 0; kx < S; kx++) {
          const i = ro + colOff[x * S + kx];
          const r = data[i], g = data[i + 1], b = data[i + 2];
          const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
          acc += 0.1495 * r + 0.2935 * g + 0.057 * b + 0.5 * mn;
        }
      }
      gray[y * w + x] = acc * inv;
    }
  }
  return { gray, w, h, sx, sy };
}

/** Separable 9-tap binomial blur (the 1-4-6-4-1 kernel applied twice,
 *  sigma ≈ 1.4 px) with clamped edges; the interior skips the clamping. */
function blur9(src: Float32Array, w: number, h: number): Float32Array {
  const K = [1 / 256, 8 / 256, 28 / 256, 56 / 256, 70 / 256, 56 / 256, 28 / 256, 8 / 256, 1 / 256];
  const k0 = K[0], k1 = K[1], k2 = K[2], k3 = K[3], k4 = K[4];
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const edge = (get: (j: number) => number, n: number, c: number): number => {
    let acc = 0;
    for (let d = -4; d <= 4; d++) acc += K[d + 4] * get(c + d < 0 ? 0 : c + d >= n ? n - 1 : c + d);
    return acc;
  };
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const get = (j: number) => src[row + j];
    for (let x = 0; x < w; x++) {
      if (x < 4 || x >= w - 4) { tmp[row + x] = edge(get, w, x); continue; }
      const i = row + x;
      tmp[i] = k0 * (src[i - 4] + src[i + 4]) + k1 * (src[i - 3] + src[i + 3])
        + k2 * (src[i - 2] + src[i + 2]) + k3 * (src[i - 1] + src[i + 1]) + k4 * src[i];
    }
  }
  const w2 = 2 * w, w3 = 3 * w, w4 = 4 * w;
  for (let y = 0; y < h; y++) {
    if (y < 4 || y >= h - 4) {
      for (let x = 0; x < w; x++) out[y * w + x] = edge((j) => tmp[j * w + x], h, y);
      continue;
    }
    for (let x = 0, i = y * w; x < w; x++, i++) {
      out[i] = k0 * (tmp[i - w4] + tmp[i + w4]) + k1 * (tmp[i - w3] + tmp[i + w3])
        + k2 * (tmp[i - w2] + tmp[i + w2]) + k3 * (tmp[i - w] + tmp[i + w]) + k4 * tmp[i];
    }
  }
  return out;
}

/** Robust per-pixel noise level of the blurred image: the median absolute
 *  difference of pixels two apart, which edges (a minority) barely move. */
function noiseSigma(gray: Float32Array, w: number, h: number): number {
  const hist = new Uint32Array(256);
  let n = 0;
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x + 2 < w; x += 2) {
      const d = Math.abs(gray[y * w + x] - gray[y * w + x + 2]);
      hist[d > 255 ? 255 : d | 0]++;
      n++;
    }
  }
  let acc = 0, med = 0;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc * 2 >= n) { med = i + 0.5; break; }
  }
  return med / 0.6745 / Math.SQRT2;
}

/** Otsu's threshold over the working image, or null for a nearly flat one. */
function otsuThreshold(gray: Float32Array): number | null {
  const hist = new Float64Array(256);
  for (let i = 0; i < gray.length; i++) {
    const v = gray[i];
    hist[v >= 255 ? 255 : v <= 0 ? 0 : v | 0]++;
  }
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = -1, bestT = 0;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; bestT = t; }
  }
  // Classes closer than ~12 levels apart are noise, not paper on a desk.
  const mean = sum / total;
  const spread = Math.sqrt(best / (total * total));
  if (best <= 0 || spread < 6 || !Number.isFinite(mean)) return null;
  return bestT + 0.5;
}

// ---------------------------------------------------------------------------
// The line reader

interface Line {
  nx: number; ny: number; rho: number; border: boolean;
  /** Origin and direction of the in-frame segment's parametrisation. */
  ox: number; oy: number; ux: number; uy: number;
  t0: number; len: number;
  /** Prefix counts of supported samples, page on the +n side and on the -n side. */
  plus: Int32Array; minus: Int32Array;
}

interface Found { quad: Point[]; confidence: number }

function detectByLines(gray: Float32Array, w: number, h: number, sigma: number, otsu: number | null): Found | null {
  const delta = Math.max(10, 3 * sigma * Math.SQRT2);
  const peaks = houghLines(gray, w, h, sigma);
  const lines: Line[] = peaks.map((p) => makeLine(p.nx, p.ny, p.rho, false, gray, w, h, delta, otsu));
  if (otsu !== null) {
    lines.push(
      makeLine(1, 0, 0, true, gray, w, h, delta, otsu),
      makeLine(1, 0, w - 1, true, gray, w, h, delta, otsu),
      makeLine(0, 1, 0, true, gray, w, h, delta, otsu),
      makeLine(0, 1, h - 1, true, gray, w, h, delta, otsu),
    );
  }
  const n = lines.length;
  if (n < 4) return null;

  // Every pairwise intersection once.
  const ix = new Float64Array(n * n).fill(NaN);
  const iy = new Float64Array(n * n).fill(NaN);
  const dots = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = lines[i], b = lines[j];
      const dot = Math.abs(a.nx * b.nx + a.ny * b.ny);
      dots[i * n + j] = dots[j * n + i] = dot;
      const det = a.nx * b.ny - a.ny * b.nx;
      if (Math.abs(det) < 1e-6) continue;
      const x = (a.rho * b.ny - b.rho * a.ny) / det;
      const y = (a.nx * b.rho - b.nx * a.rho) / det;
      ix[i * n + j] = ix[j * n + i] = x;
      iy[i * n + j] = iy[j * n + i] = y;
    }
  }

  const COS_PARALLEL = Math.cos(35 * DEG);
  const COS_CROSS = Math.cos(30 * DEG);
  const pairs: number[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (lines[i].border && lines[j].border) continue;
      if (dots[i * n + j] >= COS_PARALLEL) pairs.push(i, j);
    }
  }

  // A corner may sit off the photo (a sheet running out of the frame); only
  // the in-frame part of each side is scored, and the corner is clamped to
  // the frame at the end.
  const tol = 0.12 * Math.max(w, h);
  const minSide = 0.12 * Math.min(w, h);
  const frame = w * h;
  const cx = new Float64Array(4), cy = new Float64Array(4);
  const sideLine = [0, 0, 0, 0];
  let best: { score: number; corners: Point[]; sides: number[]; frac: number; minFrac: number; borders: number } | null = null;

  for (let p = 0; p < pairs.length; p += 2) {
    const a1 = pairs[p], a2 = pairs[p + 1];
    for (let q = p + 2; q < pairs.length; q += 2) {
      const b1 = pairs[q], b2 = pairs[q + 1];
      if (b1 === a1 || b1 === a2 || b2 === a1 || b2 === a2) continue;
      const borders = +lines[a1].border + +lines[a2].border + +lines[b1].border + +lines[b2].border;
      if (borders > 1) continue;
      if (dots[a1 * n + b1] > COS_CROSS || dots[a1 * n + b2] > COS_CROSS
        || dots[a2 * n + b1] > COS_CROSS || dots[a2 * n + b2] > COS_CROSS) continue;
      // Sides in order a1, b1, a2, b2; corner k ends side k.
      cx[0] = ix[a1 * n + b1]; cy[0] = iy[a1 * n + b1];
      cx[1] = ix[b1 * n + a2]; cy[1] = iy[b1 * n + a2];
      cx[2] = ix[a2 * n + b2]; cy[2] = iy[a2 * n + b2];
      cx[3] = ix[b2 * n + a1]; cy[3] = iy[b2 * n + a1];
      let ok = true;
      for (let k = 0; k < 4 && ok; k++) {
        if (!(cx[k] >= -tol && cx[k] <= w - 1 + tol && cy[k] >= -tol && cy[k] <= h - 1 + tol)) ok = false;
      }
      if (!ok) continue;
      const corners: Point[] = [
        { x: cx[0], y: cy[0] }, { x: cx[1], y: cy[1] }, { x: cx[2], y: cy[2] }, { x: cx[3], y: cy[3] },
      ];
      if (!isConvex(corners)) continue;
      const area = polygonArea(corners);
      if (area < 0.08 * frame) continue;
      if (!plausibleCorners(corners, minSide)) continue;

      const gx = (cx[0] + cx[1] + cx[2] + cx[3]) / 4, gy = (cy[0] + cy[1] + cy[2] + cy[3]) / 4;
      sideLine[0] = a1; sideLine[1] = b1; sideLine[2] = a2; sideLine[3] = b2;
      let total = 0, perimeter = 0, minFrac = 1;
      for (let k = 0; k < 4 && ok; k++) {
        const line = lines[sideLine[k]];
        const start = corners[(k + 3) % 4], end = corners[k];
        const s = sideSupport(line, start, end, gx, gy);
        const sup = line.border ? s.sup * 0.85 : s.sup;
        const frac = sup / s.len;
        if (frac < 0.5 || s.len < 0.5 * s.span) ok = false;
        if (frac < minFrac) minFrac = frac;
        total += sup;
        perimeter += s.len;
      }
      if (!ok) continue;
      const frac = total / perimeter;
      const score = total * frac * frac * minFrac;
      if (!best || score > best.score) {
        best = { score, corners, sides: [a1, b1, a2, b2], frac, minFrac, borders };
      }
    }
  }
  if (!best) return null;

  let confidence = 0.7 * clamp01((best.frac - 0.5) / 0.4) + 0.3 * clamp01((best.minFrac - 0.5) / 0.35);
  if (best.borders) confidence *= 0.85;
  const refined = refineQuad(gray, w, h, best.corners, best.sides.map((i) => lines[i]), delta);
  return { quad: refined ?? best.corners, confidence };
}

/** Sides long enough, corners neither needle-sharp nor nearly flat. */
function plausibleCorners(c: readonly Point[], minSide: number): boolean {
  const COS_LIMIT = Math.cos(30 * DEG);
  for (let k = 0; k < 4; k++) {
    const p = c[(k + 3) % 4], m = c[k], nx = c[(k + 1) % 4];
    const ax = p.x - m.x, ay = p.y - m.y, bx = nx.x - m.x, by = nx.y - m.y;
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    if (la < minSide) return false;
    if (Math.abs((ax * bx + ay * by) / (la * lb)) > COS_LIMIT) return false;
  }
  return true;
}

/** Supported samples and in-frame length of the side from `p` to `q` on
 *  `line` (and its whole length, `span`), with the page assumed on the side
 *  of (cx, cy). */
function sideSupport(line: Line, p: Point, q: Point, cx: number, cy: number): { sup: number; len: number; span: number } {
  const tp = (p.x - line.ox) * line.ux + (p.y - line.oy) * line.uy;
  const tq = (q.x - line.ox) * line.ux + (q.y - line.oy) * line.uy;
  let lo = Math.min(tp, tq), hi = Math.max(tp, tq);
  const trim = Math.min(3, 0.1 * (hi - lo));
  lo += trim; hi -= trim;
  const span = Math.max(1, hi - lo + 1);
  const inward = (cx - p.x) * line.nx + (cy - p.y) * line.ny > 0;
  const pre = inward ? line.plus : line.minus;
  const k0 = Math.max(0, Math.ceil(lo - line.t0));
  const k1 = Math.min(line.len - 1, Math.floor(hi - line.t0));
  return { sup: k1 >= k0 ? pre[k1 + 1] - pre[k0] : 0, len: Math.max(1, k1 - k0 + 1), span };
}

/** Gradient-direction Hough transform: each thinned edge pixel votes only
 *  within ±3° of its own gradient direction, weighted by strength, which
 *  keeps the accumulator clean and cheap. Returns the strongest distinct lines
 *  as x·nx + y·ny = rho. */
function houghLines(gray: Float32Array, w: number, h: number, sigma: number): { nx: number; ny: number; rho: number }[] {
  const N = w * h;
  const gxA = new Float32Array(N), gyA = new Float32Array(N), mag = new Float32Array(N);
  const B = 3; // ignore the outermost pixels: clamped blur makes fake edges there
  for (let y = B; y < h - B; y++) {
    for (let x = B; x < w - B; x++) {
      const i = y * w + x;
      const tl = gray[i - w - 1], tc = gray[i - w], tr = gray[i - w + 1];
      const ml = gray[i - 1], mr = gray[i + 1];
      const bl = gray[i + w - 1], bc = gray[i + w], br = gray[i + w + 1];
      const gx = (tr + 2 * mr + br - tl - 2 * ml - bl) / 8;
      const gy = (bl + 2 * bc + br - tl - 2 * tc - tr) / 8;
      gxA[i] = gx; gyA[i] = gy;
      mag[i] = Math.sqrt(gx * gx + gy * gy);
    }
  }
  // Threshold: above the noise only. A contrast-based percentile would let
  // a page full of high-contrast text push the softer page outline out.
  const thr = Math.max(3, 3 * sigma);

  const T = 180;
  const cosT = new Float64Array(T), sinT = new Float64Array(T);
  for (let t = 0; t < T; t++) { cosT[t] = Math.cos(t * DEG); sinT[t] = Math.sin(t * DEG); }
  const rhoMax = Math.ceil(Math.hypot(w, h));
  const R = 2 * rhoMax + 1;
  const acc = new Float32Array(T * R);
  for (let y = B + 1; y < h - B - 1; y++) {
    for (let x = B + 1; x < w - B - 1; x++) {
      const i = y * w + x;
      const m = mag[i];
      if (m < thr) continue;
      const gx = gxA[i], gy = gyA[i];
      // Thin: keep only the ridge across the edge.
      const ax = Math.abs(gx), ay = Math.abs(gy);
      let m1: number, m2: number;
      if (ax > 2.414 * ay) { m1 = mag[i - 1]; m2 = mag[i + 1]; }
      else if (ay > 2.414 * ax) { m1 = mag[i - w]; m2 = mag[i + w]; }
      else if (gx * gy > 0) { m1 = mag[i - w - 1]; m2 = mag[i + w + 1]; }
      else { m1 = mag[i - w + 1]; m2 = mag[i + w - 1]; }
      if (m < m1 || m < m2) continue;
      let phi = Math.atan2(gy, gx);
      if (phi < 0) phi += Math.PI;
      const ti = Math.round(phi / DEG) % T;
      const wgt = Math.min(m / thr, 2);
      for (let d = -3; d <= 3; d++) {
        const t = (ti + d + T) % T;
        const r = Math.round(x * cosT[t] + y * sinT[t]) + rhoMax;
        acc[t * R + r] += wgt;
      }
    }
  }

  const minVotes = Math.max(12, 0.1 * Math.min(w, h));
  const cands: { t: number; r: number; v: number }[] = [];
  for (let t = 0; t < T; t++) {
    for (let r = 1; r < R - 1; r++) {
      const v = acc[t * R + r];
      if (v < minVotes) continue;
      let isMax = true;
      for (let dt = -2; dt <= 2 && isMax; dt++) {
        let tt = t + dt, rr = r;
        if (tt < 0) { tt += T; rr = R - 1 - r; } else if (tt >= T) { tt -= T; rr = R - 1 - r; }
        for (let dr = -3; dr <= 3; dr++) {
          if (dt === 0 && dr === 0) continue;
          const r2 = rr + dr;
          if (r2 < 0 || r2 >= R) continue;
          const v2 = acc[tt * R + r2];
          if (v2 > v || (v2 === v && (dt < 0 || (dt === 0 && dr < 0)))) { isMax = false; break; }
        }
      }
      if (isMax) cands.push({ t, r, v });
    }
  }
  cands.sort((a, b) => b.v - a.v);
  const kept: { t: number; rho: number }[] = [];
  for (const c of cands) {
    if (kept.length >= MAX_LINES) break;
    const rho = c.r - rhoMax;
    let dup = false;
    for (const k of kept) {
      let dt = Math.abs(c.t - k.t), dr = Math.abs(rho - k.rho);
      if (dt > 90) { dt = T - dt; dr = Math.abs(rho + k.rho); }
      if (dt <= 3 && dr <= 6) { dup = true; break; }
    }
    if (!dup) kept.push({ t: c.t, rho });
  }
  return kept.map((k) => ({ nx: cosT[k.t], ny: sinT[k.t], rho: k.rho }));
}

/** A candidate line with its in-frame segment and per-sample support: a
 *  sample is supported for "page on +n" when, within ±1 px of the line, the
 *  image 2 px towards +n is brighter by more than `delta` than 2 px towards
 *  -n, and still clearly brighter than `FAR` px towards -n. A frame border instead counts a sample when the pixel just inside is
 *  paper-bright. */
function makeLine(nx: number, ny: number, rho: number, border: boolean, gray: Float32Array, w: number, h: number, delta: number, otsu: number | null): Line {
  const ux = -ny, uy = nx;
  const ox = rho * nx, oy = rho * ny;
  let t0 = -Infinity, t1 = Infinity;
  if (Math.abs(ux) < 1e-9) {
    if (ox < -0.5 || ox > w - 0.5) t1 = -Infinity;
  } else {
    const a = -ox / ux, b = (w - 1 - ox) / ux;
    t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
  }
  if (Math.abs(uy) < 1e-9) {
    if (oy < -0.5 || oy > h - 0.5) t1 = -Infinity;
  } else {
    const a = -oy / uy, b = (h - 1 - oy) / uy;
    t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
  }
  const len = t1 >= t0 ? Math.floor(t1 - t0) + 1 : 0;
  const plus = new Int32Array(len + 1), minus = new Int32Array(len + 1);
  const at = (x: number, y: number): number => {
    const xi = x < 0 ? 0 : x > w - 1 ? w - 1 : Math.round(x);
    const yi = y < 0 ? 0 : y > h - 1 ? h - 1 : Math.round(y);
    return gray[yi * w + xi];
  };
  const bright = otsu ?? 256;
  for (let k = 0; k < len; k++) {
    const t = t0 + k;
    const px = ox + t * ux, py = oy + t * uy;
    let sp = 0, sm = 0;
    if (border) {
      if (at(px + 3 * nx, py + 3 * ny) >= bright) sp = 1;
      if (at(px - 3 * nx, py - 3 * ny) >= bright) sm = 1;
    } else {
      for (let s = -1; s <= 1; s++) {
        const qx = px + s * nx, qy = py + s * ny;
        const a = at(qx + 2 * nx, qy + 2 * ny), b = at(qx - 2 * nx, qy - 2 * ny);
        // The far probe tells a page edge (background continues outward)
        // from a line of text (paper again a few pixels on).
        if (a - b > delta && a - at(qx - FAR * nx, qy - FAR * ny) > 0.5 * delta) sp = 1;
        if (b - a > delta && b - at(qx + FAR * nx, qy + FAR * ny) > 0.5 * delta) sm = 1;
      }
    }
    plus[k + 1] = plus[k] + sp;
    minus[k + 1] = minus[k] + sm;
  }
  return { nx, ny, rho, border, ox, oy, ux, uy, t0: Number.isFinite(t0) ? t0 : 0, len, plus, minus };
}

function bilinear(gray: Float32Array, w: number, h: number, x: number, y: number): number {
  x = x < 0 ? 0 : x > w - 1 ? w - 1 : x;
  y = y < 0 ? 0 : y > h - 1 ? h - 1 : y;
  const x0 = Math.min(w - 2, Math.floor(x)), y0 = Math.min(h - 2, Math.floor(y));
  const fx = x - x0, fy = y - y0;
  const i = y0 * w + x0;
  const top = gray[i] + (gray[i + 1] - gray[i]) * fx;
  const bot = gray[i + w] + (gray[i + w + 1] - gray[i + w]) * fx;
  return top + (bot - top) * fy;
}

interface SimpleLine { nx: number; ny: number; rho: number }

/** Refits each non-border side to the sub-pixel position of the strongest
 *  inward-bright edge near it (total least squares, one outlier pass) and
 *  re-intersects. Returns null to keep the coarse quad when a fit is thin or
 *  moves a corner implausibly far. */
function refineQuad(gray: Float32Array, w: number, h: number, corners: Point[], sides: Line[], delta: number): Point[] | null {
  const gx = (corners[0].x + corners[1].x + corners[2].x + corners[3].x) / 4;
  const gy = (corners[0].y + corners[1].y + corners[2].y + corners[3].y) / 4;
  const fitted: SimpleLine[] = [];
  for (let k = 0; k < 4; k++) {
    const line = sides[k];
    const coarse = { nx: line.nx, ny: line.ny, rho: line.rho };
    if (line.border) { fitted.push(coarse); continue; }
    const p = corners[(k + 3) % 4], q = corners[k];
    const sign = (gx - p.x) * line.nx + (gy - p.y) * line.ny > 0 ? 1 : -1;
    const nx = line.nx * sign, ny = line.ny * sign;
    const dx = q.x - p.x, dy = q.y - p.y;
    const len = Math.hypot(dx, dy);
    const count = Math.max(8, Math.floor(len / 3));
    const xs: number[] = [], ys: number[] = [];
    const STEP = 0.5;
    const vals = new Float64Array(17);
    for (let i = 0; i <= count; i++) {
      const f = 0.1 + 0.8 * (i / count);
      const sx = p.x + f * dx, sy = p.y + f * dy;
      let bi = -1, bv = -Infinity;
      for (let j = 0; j < 17; j++) {
        const s = (j - 8) * STEP;
        const qx = sx + s * nx, qy = sy + s * ny;
        const v = bilinear(gray, w, h, qx + nx, qy + ny) - bilinear(gray, w, h, qx - nx, qy - ny);
        vals[j] = v;
        if (v > bv) { bv = v; bi = j; }
      }
      if (bv < delta * 0.5) continue;
      let off = 0;
      if (bi > 0 && bi < 16) {
        const vm = vals[bi - 1], vp = vals[bi + 1];
        const den = vm - 2 * bv + vp;
        if (den < 0) off = clamp(0.5 * (vm - vp) / den, -0.5, 0.5);
      }
      const s = (bi - 8 + off) * STEP;
      xs.push(sx + s * nx); ys.push(sy + s * ny);
    }
    let fit = fitLine(xs, ys, null);
    if (fit) fit = fitLine(xs, ys, fit) ?? fit;
    if (!fit || xs.length < 6) { fitted.push(coarse); continue; }
    if (fit.nx * line.nx + fit.ny * line.ny < 0) { fit.nx = -fit.nx; fit.ny = -fit.ny; fit.rho = -fit.rho; }
    fitted.push(fit);
  }
  const out: Point[] = [];
  const maxMove = 0.05 * Math.max(w, h);
  for (let k = 0; k < 4; k++) {
    const a = fitted[k], b = fitted[(k + 1) % 4];
    const det = a.nx * b.ny - a.ny * b.nx;
    if (Math.abs(det) < 1e-6) return null;
    const x = (a.rho * b.ny - b.rho * a.ny) / det;
    const y = (a.nx * b.rho - b.nx * a.rho) / det;
    if (Math.hypot(x - corners[k].x, y - corners[k].y) > maxMove) return null;
    out.push({ x, y });
  }
  return isConvex(out) ? out : null;
}

/** Total-least-squares line through the points; with `prev`, only the
 *  points within 1.5 px of it count. */
function fitLine(xs: number[], ys: number[], prev: SimpleLine | null): SimpleLine | null {
  let n = 0, mx = 0, my = 0;
  const inlier = (i: number) => !prev || Math.abs(xs[i] * prev.nx + ys[i] * prev.ny - prev.rho) <= 1.5;
  for (let i = 0; i < xs.length; i++) if (inlier(i)) { mx += xs[i]; my += ys[i]; n++; }
  if (n < 6) return null;
  mx /= n; my /= n;
  let sxx = 0, syy = 0, sxy = 0;
  for (let i = 0; i < xs.length; i++) {
    if (!inlier(i)) continue;
    const dx = xs[i] - mx, dy = ys[i] - my;
    sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
  }
  // Direction = principal axis; the normal is perpendicular to it.
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const nx = -Math.sin(theta), ny = Math.cos(theta);
  return { nx, ny, rho: mx * nx + my * ny };
}

// ---------------------------------------------------------------------------
// The brightness reader

function detectByBrightness(gray: Float32Array, w: number, h: number, thr: number): Found | null {
  const N = w * h;
  const labels = new Int32Array(N);
  const queue = new Int32Array(N);
  let bestId = 0, bestSize = 0, next = 1;
  for (let s = 0; s < N; s++) {
    if (labels[s] || gray[s] < thr) continue;
    const id = next++;
    let head = 0, tail = 0;
    queue[tail++] = s; labels[s] = id;
    while (head < tail) {
      const i = queue[head++];
      const x = i % w;
      if (x > 0 && !labels[i - 1] && gray[i - 1] >= thr) { labels[i - 1] = id; queue[tail++] = i - 1; }
      if (x < w - 1 && !labels[i + 1] && gray[i + 1] >= thr) { labels[i + 1] = id; queue[tail++] = i + 1; }
      if (i >= w && !labels[i - w] && gray[i - w] >= thr) { labels[i - w] = id; queue[tail++] = i - w; }
      if (i < N - w && !labels[i + w] && gray[i + w] >= thr) { labels[i + w] = id; queue[tail++] = i + w; }
    }
    if (tail > bestSize) { bestSize = tail; bestId = id; }
  }
  if (bestSize < 0.06 * N || bestSize > 0.9 * N) return null;

  // Row extremes carry the whole convex hull; their spans fill text holes.
  const pts: Point[] = [];
  let spanArea = 0;
  let touchL = 0, touchR = 0, touchT = 0, touchB = 0;
  for (let y = 0; y < h; y++) {
    let lo = -1, hi = -1;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (labels[row + x] === bestId) { if (lo < 0) lo = x; hi = x; }
    }
    if (lo < 0) continue;
    spanArea += hi - lo + 1;
    if (lo === 0) touchL++;
    if (hi === w - 1) touchR++;
    if (y === 0) touchT += hi - lo + 1;
    if (y === h - 1) touchB += hi - lo + 1;
    pts.push({ x: lo, y }, { x: hi, y });
  }
  const touched = +(touchL > 0.2 * h) + +(touchR > 0.2 * h) + +(touchT > 0.2 * w) + +(touchB > 0.2 * w);
  if (touched >= 2) return null;
  let hull = convexHull(pts);
  if (hull.length < 4) return null;
  if (hull.length > 120) {
    const step = hull.length / 120;
    const thin: Point[] = [];
    for (let i = 0; i < 120; i++) thin.push(hull[Math.floor(i * step)]);
    hull = thin;
  }
  const quad = largestInscribedQuad(hull);
  if (!quad) return null;
  const qa = polygonArea(quad);
  if (qa < 0.06 * N) return null;
  // Pixel spans count whole pixels, the hull runs through pixel centres.
  const fill = spanArea / (qa + polygonPerimeter(quad) / 2);
  if (!isConvex(quad) || !plausibleCorners(quad, 0.12 * Math.min(w, h))) return null;
  const confidence = clamp01((fill - 0.86) / 0.1) * (touched ? 0.8 : 1);
  return confidence > 0 ? { quad, confidence } : null;
}

function polygonPerimeter(q: readonly Point[]): number {
  let s = 0;
  for (let i = 0; i < q.length; i++) {
    const a = q[i], b = q[(i + 1) % q.length];
    s += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return s;
}

/** Andrew's monotone chain; counter-clockwise in y-up terms, no collinear points. */
function convexHull(points: Point[]): Point[] {
  const pts = points.slice().sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length < 3) return pts;
  const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Point[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop(); upper.pop();
  return lower.concat(upper);
}

/** The largest-area quad with corners on hull vertices: for each diagonal,
 *  the farthest vertex on either side. O(n³) on at most 120 vertices. */
function largestInscribedQuad(hull: Point[]): Point[] | null {
  const n = hull.length;
  const tri = (a: Point, b: Point, c: Point) => Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2;
  let best = 0, quad: Point[] | null = null;
  for (let i = 0; i < n; i++) {
    for (let k = i + 2; k < n; k++) {
      let bj = -1, bjA = 0;
      for (let j = i + 1; j < k; j++) {
        const a = tri(hull[i], hull[j], hull[k]);
        if (a > bjA) { bjA = a; bj = j; }
      }
      let bl = -1, blA = 0;
      for (let l = k + 1; l < n + i; l++) {
        const a = tri(hull[k], hull[l % n], hull[i]);
        if (a > blA) { blA = a; bl = l % n; }
      }
      if (bj < 0 || bl < 0) continue;
      if (bjA + blA > best) {
        best = bjA + blA;
        quad = [hull[i], hull[bj], hull[k], hull[bl]];
      }
    }
  }
  return quad;
}
