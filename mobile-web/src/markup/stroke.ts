/**
 * The ink engine: from the pointer's raw samples to the points and pressures
 * a pen stroke stores (`docs/pdf_handwriting_feel_plan.md` §A). Both hosts —
 * the phone's `MarkupView` and the desktop's `PdfMarkupLayer` — feed it, so a
 * stroke drawn on either stores alike. The stored mark does not change shape
 * (`InkMark`, `[x, y, pressure]` samples drawn as midpoint curves by
 * `rasterize.ts`); this only decides which points and pressures go in.
 *
 * Per stroke, a `StrokeBuilder`:
 *
 * - **Position** goes through a One Euro filter (Casiez et al., CHI 2012): a
 *   low pass whose cutoff rises with the pen's speed, so it holds steady at
 *   rest and barely lags at speed. Its lag at a steady speed `v` (CSS px/s) is
 *   `v / (2π (minCutoff + beta·v))` — below `1 / (2π·beta)` at any speed. A
 *   stylus gets a light one (`STYLUS_FILTER`), so the cusps of small quick
 *   handwriting survive; a finger or a mouse a stronger one
 *   (`POINTER_FILTER`): a mouse's one-pixel staircase is the jitter there.
 * - **Pressure** follows the pen's tip (`PenTip`, a pen preference): `ball`
 *   stores the even 0.5; `fountain` a stylus's reading through the pressure
 *   curve (`strokePressure`), low-passed, and for a finger or a mouse a mild
 *   speed response (slow a little wider, fast a little finer) with short
 *   tapered ends; `brush` the same over the whole width range with longer
 *   tapers. The other styles (marker, dashed, arrow) draw evenly: 0.5.
 *
 * Everything is in page units; `unit` (page units per CSS px) turns the
 * thresholds, which are in screen terms, into them, so the feel holds at any
 * zoom. Time comes only from the samples' stamps (`PointerEvent.timeStamp`):
 * the same samples always make the same stroke.
 *
 * How a host drives it (see also `wetInk.ts`):
 *
 * 1. `pointerdown`: `new StrokeBuilder(tuning)`, then `add` the down event.
 * 2. `pointermove`: `add` each of `getCoalescedEvents()` (the event itself
 *    where there are none), then show `preview(getPredictedEvents())` —
 *    predicted samples only ever go to `preview`, never to `add`.
 * 3. `pointerup`: `add` the up event when it moved, then store
 *    `finishStroke({ …mark, points: finish() }, size)`.
 *
 * Only the last `SETTLING` points of `points()` may still change; the rest
 * are final the moment they are returned.
 */

import type { PenStyle } from "./layer";
import { strokePressure, type PenTip, type PressureCurve } from "./pen";

/** One pointer sample: its place in page units, the device's raw pressure
 * (0…1; a finger or a mouse reports 0.5 or 0), its time stamp in ms and
 * whether it came from a stylus (`pointerType === "pen"`). */
export type InkSample = { x: number; y: number; pressure: number; t: number; stylus: boolean };

/** What shapes a stroke: the style it is drawn in, the plain pen's tip, the
 * stylus's pressure curve, and `unit` — page units per CSS pixel at the
 * zoom it is drawn at. */
export type StrokeTuning = { style: PenStyle; tip: PenTip; curve: PressureCurve; unit: number };

/** A stored sample, `[x, y, pressure]`, as `InkMark.points` holds it. */
export type InkPoint = [number, number, number];

/** How many of the last points `points()` returns may still change: the
 * newest is provisional while it lies within `MIN_STEP_PX` of the one before
 * it — it moves on, and is replaced, until the pen takes it further. Every
 * earlier point is final, so a host may redraw only this tail. */
export const SETTLING = 1;

/** A raw sample closer than this (CSS px) to the last one kept, and pressed
 * alike, is dropped: a resting pen's sensor noise, and the repeats some
 * browsers coalesce, add nothing. */
export const DEDUPE_PX = 0.2;
/** …"pressed alike": within this of the last kept reading. */
const DEDUPE_PRESSURE = 0.01;
/** Stabilised points lie at least this far apart (CSS px): a quarter of the
 * finest line, so the curves keep every turn of small handwriting without a
 * point per sensor tick. */
export const MIN_STEP_PX = 0.5;
/** A stroke whose samples all stay within this of its first (CSS px) is a
 * tap: one dot. */
export const TAP_PX = 1;

/** A One Euro filter's tuning: the cutoff (Hz) at rest, how fast it rises with
 * speed (Hz per CSS px/s), and the cutoff (Hz) of the speed estimate itself. */
export type EuroTuning = { minCutoff: number; beta: number; dCutoff: number };
/** A stylus: steady at rest (1 Hz holds a resting nib still), and at speed a
 * lag under `1 / (2π·0.6)` ≈ 0.27 px. A stylus is precise; what a filter
 * costs it is the cusps of quick small writing — a low pass cuts the tip of
 * a "w" by about its delay times the pen's speed — so it is kept light: the
 * cusps of a "w" 6 px high written in a quarter second stay within half a
 * pixel (simulated in `PdfMarkupStroke.test.ts`), and slow wobble still
 * drops by a third. The speed estimate (10 Hz) settles within ~15 ms, so a
 * stroke that sets off fast is not dragged by a cutoff still tuned for rest. */
export const STYLUS_FILTER: Readonly<EuroTuning> = Object.freeze({ minCutoff: 1, beta: 0.6, dCutoff: 10 });
/** A finger or a mouse: stronger, for a mouse's one-pixel staircase (its
 * stray from the line it runs along halves) and a finger's wobble — at the
 * cost of a lag under `1 / (2π·0.12)` ≈ 1.3 px at any speed, and cusps of
 * small quick writing rounded by about a pixel. */
export const POINTER_FILTER: Readonly<EuroTuning> = Object.freeze({ minCutoff: 1, beta: 0.12, dCutoff: 10 });
/** The shortest time step the filter takes (ms): samples a browser stamps
 * alike would otherwise read as an infinite speed. */
const MIN_DT_MS = 1;

/** A stylus's reading low-passed with this time constant (ms): a quick wobble
 * of the hand's pressure no longer shows as beads of width, while a real
 * press reaches its plateau within a tenth of a second. */
export const STYLUS_PRESSURE_TAU_MS = 18;
/** A finger's or a mouse's speed response low-passed with this (ms): a
 * gentle swell, never a flicker. */
export const SPEED_PRESSURE_TAU_MS = 60;
/** The speed (CSS px/s) at which the speed response is halfway between its
 * slow and fast ends; handwriting runs at about 200–600 px/s. */
export const SPEED_HALF = 450;

/** Per tip, for a finger or a mouse: the stored pressure when slow and when
 * fast; and for every source the tapered ends — their length (CSS px, at
 * most a third of the stroke each) and the share of the pressure left at the
 * very end. */
export const TIP_SHAPE: Record<Exclude<PenTip, "ball">, { slow: number; fast: number; taper: number; floor: number }> = {
  // Within about 0.35–0.65 (0.72–1.21 × base width): mild, still a pen.
  fountain: { slow: 0.65, fast: 0.35, taper: 8, floor: 0.45 },
  // The whole range, about 0.05–1, and twice the taper.
  brush: { slow: 1, fast: 0.08, taper: 18, floor: 0.08 },
};
/** A stylus under the brush: its curved reading spread over 0.05…1 and
 * bent, so a light touch draws a hairline and a firm one the full width. */
const BRUSH_STYLUS_MIN = 0.05;
const BRUSH_STYLUS_GAMMA = 1.4;

/** One stabilised point, before the tapers: its place, its pressure and how
 * far along the stroke it lies (page units). */
type Kept = { x: number; y: number; p: number; s: number };

/** Ease-out from 0 to 1: a taper that widens quickly, then settles. */
function easeOut(u: number): number {
  const c = Math.min(1, Math.max(0, u));
  return c * (2 - c);
}

/** One stroke, sample by sample — see the module comment. */
export class StrokeBuilder {
  private readonly tuning: StrokeTuning;
  /** Whether the stroke is drawn by a stylus — fixed by its first sample. */
  private stylus = false;
  private started = false;
  /** The last raw sample kept, and the newest seen (kept or not). */
  private lastRaw: InkSample | null = null;
  private newest: InkSample | null = null;
  private first: InkSample | null = null;
  /** The stylus's last real reading (above 0), carried over samples without one. */
  private reading: number | null = null;
  private readings: number[] = [];
  /** The filter's state: place, speed estimate (page units/s). */
  private fx = 0;
  private fy = 0;
  private vx = 0;
  private vy = 0;
  private pressure = 0.5;
  private moved = 0;
  private readonly kept: Kept[] = [];
  /** Whether the last kept point is still provisional (`SETTLING`). */
  private provisional = false;

  constructor(tuning: StrokeTuning) {
    this.tuning = { ...tuning, unit: tuning.unit > 0 && Number.isFinite(tuning.unit) ? tuning.unit : 1 };
  }

  /** Whether the stroke's pressures follow the pen at all: only the plain pen
   * under a fountain or brush tip. */
  private get pressured(): boolean {
    return (this.tuning.style ?? "pen") === "pen" && this.tuning.tip !== "ball";
  }

  private get euro(): Readonly<EuroTuning> {
    return this.stylus ? STYLUS_FILTER : POINTER_FILTER;
  }

  /** A stylus reading as the tip stores it. */
  private stylusTarget(raw: number): number {
    const curved = strokePressure("pen", raw, this.tuning.curve);
    if (this.tuning.tip !== "brush") return curved;
    return BRUSH_STYLUS_MIN + (1 - BRUSH_STYLUS_MIN) * curved ** BRUSH_STYLUS_GAMMA;
  }

  /** A finger's or a mouse's speed (CSS px/s) as the tip stores it. */
  private speedTarget(speed: number): number {
    const shape = TIP_SHAPE[this.tuning.tip === "brush" ? "brush" : "fountain"];
    const fast = speed / (speed + SPEED_HALF);
    return shape.slow + (shape.fast - shape.slow) * fast;
  }

  /** Takes one real sample (never a predicted one). */
  add(sample: InkSample): void {
    if (!Number.isFinite(sample.x) || !Number.isFinite(sample.y) || !Number.isFinite(sample.t)) return;
    const unit = this.tuning.unit;
    this.newest = sample;
    if (!this.started) {
      this.started = true;
      this.stylus = sample.stylus;
      this.first = sample;
      this.lastRaw = sample;
      this.fx = sample.x;
      this.fy = sample.y;
      const raw = this.rawReading(sample);
      this.pressure = !this.pressured ? 0.5 : this.stylus ? this.stylusTarget(raw ?? 0.5) : this.speedTarget(0);
      this.kept.push({ x: sample.x, y: sample.y, p: this.pressure, s: 0 });
      return;
    }
    const last = this.lastRaw!;
    const raw = this.rawReading(sample);
    const step = Math.hypot(sample.x - last.x, sample.y - last.y) / unit;
    const lastRawReading = this.stylus ? (last.pressure > 0 ? last.pressure : this.reading) : null;
    const samePressure = !this.stylus || raw === null || lastRawReading === null || Math.abs(raw - lastRawReading) < DEDUPE_PRESSURE;
    if (step < DEDUPE_PX && samePressure) return;
    this.moved = Math.max(this.moved, Math.hypot(sample.x - this.first!.x, sample.y - this.first!.y) / unit);
    const dt = Math.max(MIN_DT_MS, sample.t - last.t) / 1000;
    this.lastRaw = sample;

    // One Euro: the speed from the raw step, low-passed; the cutoff from it.
    const euro = this.euro;
    const alpha = (cutoff: number) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
    const ad = alpha(euro.dCutoff);
    this.vx += ad * ((sample.x - last.x) / dt - this.vx);
    this.vy += ad * ((sample.y - last.y) / dt - this.vy);
    const speed = Math.hypot(this.vx, this.vy) / unit;
    const a = alpha(euro.minCutoff + euro.beta * speed);
    this.fx += a * (sample.x - this.fx);
    this.fy += a * (sample.y - this.fy);

    if (this.pressured) {
      const target = this.stylus ? this.stylusTarget(raw ?? this.reading ?? 0.5) : this.speedTarget(speed);
      const tau = this.stylus ? STYLUS_PRESSURE_TAU_MS : SPEED_PRESSURE_TAU_MS;
      this.pressure += (1 - Math.exp(-(dt * 1000) / tau)) * (target - this.pressure);
    }
    this.keep(this.fx, this.fy, this.pressure);
  }

  /** A stylus sample's real reading, remembered; `null` for a finger, a
   * mouse, or a stylus sample without one (0) before any came. */
  private rawReading(sample: InkSample): number | null {
    if (!this.stylus) return null;
    if (sample.pressure > 0 && Number.isFinite(sample.pressure)) {
      this.reading = Math.min(1, sample.pressure);
      this.readings.push(this.reading);
    }
    return this.reading;
  }

  /** Appends a stabilised point, or moves the provisional last one on. A
   * provisional point the pen turns back from (the new one nearer the point
   * before it) is the tip of a turn — a cusp of an "n" or a "w" — and stays. */
  private keep(x: number, y: number, p: number): void {
    const minStep = MIN_STEP_PX * this.tuning.unit;
    const kept = this.kept;
    if (this.provisional) {
      const prov = kept[kept.length - 1];
      const anchor = kept[kept.length - 2];
      if (Math.hypot(x - anchor.x, y - anchor.y) >= Math.hypot(prov.x - anchor.x, prov.y - anchor.y)) kept.pop();
    }
    const anchor = kept[kept.length - 1];
    const d = Math.hypot(x - anchor.x, y - anchor.y);
    kept.push({ x, y, p, s: anchor.s + d });
    this.provisional = d < minStep;
  }

  /** The tapered pressure of `point` — a finger's or a mouse's stroke only;
   * a stylus's own reading tapers by itself. In flight (`length` null) only
   * the start tapers, over the tip's full taper; once the stroke ends both
   * ends do, each over at most a third of its `length`, so a short stroke —
   * a letter's — is not all taper. (A stroke shorter than three tapers thus
   * widens a little at its start as it lifts.) */
  private taper(point: Kept, length: number | null): number {
    if (!this.pressured || this.stylus) return point.p;
    const shape = TIP_SHAPE[this.tuning.tip === "brush" ? "brush" : "fountain"];
    const full = shape.taper * this.tuning.unit;
    const reach = length === null ? full : Math.min(full, length / 3);
    if (reach <= 0) return point.p;
    const at = (d: number) => shape.floor + (1 - shape.floor) * easeOut(d / reach);
    return point.p * at(point.s) * (length === null ? 1 : at(length - point.s));
  }

  /** The stabilised points so far — only the last `SETTLING` may still
   * change. Empty before the first sample. */
  points(): InkPoint[] {
    return this.kept.map((point): InkPoint => [point.x, point.y, this.taper(point, null)]);
  }

  /** `points()` carried on to the pointer's true newest place — and through
   * `predicted` samples, where the browser offers them — for display only:
   * the stroke on screen reaches the pen's tip, never trails it. */
  preview(predicted: readonly InkSample[] = []): InkPoint[] {
    const out = this.points();
    if (!out.length || !this.newest) return out;
    const p = out[out.length - 1][2];
    const push = (x: number, y: number) => {
      const end = out[out.length - 1];
      if (Number.isFinite(x) && Number.isFinite(y) && (x !== end[0] || y !== end[1])) out.push([x, y, p]);
    };
    push(this.newest.x, this.newest.y);
    for (const sample of predicted) push(sample.x, sample.y);
    return out;
  }

  /** Whether the stroke so far is a tap: every sample within `TAP_PX` of
   * its first. */
  isTap(): boolean {
    return this.started && this.moved <= TAP_PX;
  }

  /** The stroke as it is stored: its points ending exactly on the last real
   * sample, both ends tapered where the tip tapers. A tap is one dot at an
   * honest width — the even 0.5, or a stylus's mean reading under its tip.
   * Pure: it may be asked again (a held stroke's snap check) and the stroke
   * goes on. Empty before the first sample. */
  finish(): InkPoint[] {
    if (!this.started || !this.first) return [];
    if (this.isTap()) {
      let p = 0.5;
      if (this.pressured && this.stylus && this.readings.length) {
        p = this.stylusTarget(this.readings.reduce((sum, r) => sum + r, 0) / this.readings.length);
      }
      return [[this.first.x, this.first.y, p]];
    }
    const kept = this.kept.slice();
    const end = this.newest!;
    const last = kept[kept.length - 1];
    if (kept.length > 1 && this.provisional) {
      // The provisional point gives way to the real end.
      const anchor = kept[kept.length - 2];
      kept[kept.length - 1] = { x: end.x, y: end.y, p: last.p, s: anchor.s + Math.hypot(end.x - anchor.x, end.y - anchor.y) };
    } else if (end.x !== last.x || end.y !== last.y) {
      kept.push({ x: end.x, y: end.y, p: last.p, s: last.s + Math.hypot(end.x - last.x, end.y - last.y) });
    }
    const length = kept[kept.length - 1].s;
    return kept.map((point): InkPoint => [point.x, point.y, this.taper(point, length)]);
  }
}
