/**
 * The ink engine (`mobile-web/src/markup/stroke.ts`, `wetInk.ts`,
 * `docs/pdf_handwriting_feel_plan.md` §A): which points and pressures a pen
 * stroke stores, simulated from a 120 Hz stylus and a 125 Hz mouse, and the
 * stroke in flight drawn once per frame.
 */
import { describe, expect, it, vi } from "vitest";
import { finishStroke, type InkMark } from "../../../mobile-web/src/markup/layer";
import { strokePressure, type PenTip } from "../../../mobile-web/src/markup/pen";
import { drawMark, type Paint } from "../../../mobile-web/src/markup/rasterize";
import {
  DEDUPE_PX,
  MIN_STEP_PX,
  POINTER_FILTER,
  SETTLING,
  STYLUS_FILTER,
  StrokeBuilder,
  TIP_SHAPE,
  type InkPoint,
  type InkSample,
  type StrokeTuning,
} from "../../../mobile-web/src/markup/stroke";
import { WET_PAD_PX, WetInk, type FrameScheduler, type WetPaint } from "../../../mobile-web/src/markup/wetInk";

const TUNING: StrokeTuning = { style: "pen", tip: "fountain", curve: "normal", unit: 1 };
const STYLUS_HZ = 120;
const MOUSE_HZ = 125;

function build(samples: readonly InkSample[], tuning: Partial<StrokeTuning> = {}): StrokeBuilder {
  const builder = new StrokeBuilder({ ...TUNING, ...tuning });
  for (const sample of samples) builder.add(sample);
  return builder;
}

/** A deterministic noise source (a linear congruential generator). */
function noise(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648 - 0.5;
  };
}

/** A straight run at `speed` CSS px/s along `angle`, sampled at `hz` for
 * `ms`; `round` snaps it to whole pixels (a mouse), `jitter` adds up to that
 * much either way per axis. */
function run(speed: number, hz: number, ms: number, options: { stylus?: boolean; round?: boolean; jitter?: number; angle?: number; pressure?: (t: number) => number } = {}): InkSample[] {
  const { stylus = true, round = false, jitter = 0, angle = 0.4 } = options;
  const shake = noise(7);
  const out: InkSample[] = [];
  for (let i = 0; i * (1000 / hz) <= ms; i++) {
    const t = i * (1000 / hz);
    let x = ((speed * t) / 1000) * Math.cos(angle) + 2 * jitter * shake();
    let y = ((speed * t) / 1000) * Math.sin(angle) + 2 * jitter * shake();
    if (round) { x = Math.round(x); y = Math.round(y); }
    out.push({ x, y, pressure: options.pressure ? options.pressure(t) : stylus ? 0.5 : 0, t, stylus });
  }
  return out;
}

/** Writing through `vertices`, each stroke between two of them in `segMs`
 * with a hand's minimum-jerk profile: it slows to a stop at every vertex. */
function write(vertices: [number, number][], segMs: number, hz: number, stylus = true, t0 = 0): InkSample[] {
  const out: InkSample[] = [];
  for (let i = 1; i < vertices.length; i++) {
    const [a, b] = [vertices[i - 1], vertices[i]];
    for (let k = i === 1 ? 0 : 1; k * (1000 / hz) <= segMs + 1e-9; k++) {
      const u = (k * (1000 / hz)) / segMs;
      const s = 10 * u ** 3 - 15 * u ** 4 + 6 * u ** 5;
      out.push({ x: a[0] + (b[0] - a[0]) * s, y: a[1] + (b[1] - a[1]) * s, pressure: 0.5, t: t0 + (i - 1) * segMs + k * (1000 / hz), stylus });
    }
  }
  return out;
}

const length = (points: readonly (readonly number[])[]) =>
  points.reduce((sum, p, i) => (i ? sum + Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) : 0), 0);
/** How far a point strays from the line through the origin at `angle`. */
const off = (p: readonly number[], angle = 0.4) => Math.abs(-Math.sin(angle) * p[0] + Math.cos(angle) * p[1]);
const xy = (samples: readonly InkSample[]) => samples.map((s) => [s.x, s.y]);
/** How close the stroke's points come to `vertex`. */
const reach = (points: readonly InkPoint[], vertex: [number, number]) => Math.min(...points.map((p) => Math.hypot(p[0] - vertex[0], p[1] - vertex[1])));

describe("StrokeBuilder: position", () => {
  it("smooths a jittery stylus stroke and keeps its ends honest", () => {
    const samples = run(40, STYLUS_HZ, 1500, { jitter: 0.35 });
    const finished = build(samples).finish();
    expect(length(finished)).toBeLessThan(0.85 * length(xy(samples)));
    const rms = (points: readonly (readonly number[])[]) => Math.sqrt(points.reduce((sum, p) => sum + off(p) ** 2, 0) / points.length);
    expect(rms(finished.slice(5, -5))).toBeLessThan(0.8 * rms(xy(samples).slice(5, -5)));
    expect(finished[0].slice(0, 2)).toEqual([samples[0].x, samples[0].y]);
    expect(finished[finished.length - 1].slice(0, 2)).toEqual([samples[samples.length - 1].x, samples[samples.length - 1].y]);
  });

  it("straightens a mouse's staircase", () => {
    for (const speed of [30, 80]) {
      const samples = run(speed, MOUSE_HZ, 1500, { stylus: false, round: true });
      const before = Math.max(...xy(samples).slice(10, -10).map((p) => off(p)));
      const after = Math.max(...build(samples).points().slice(10, -10).map((p) => off(p)));
      expect(before).toBeGreaterThan(0.55);
      expect(after).toBeLessThan(0.36);
    }
  });

  it("lags the pen by at most a fraction of a pixel (stylus) or about one (mouse) at any speed", () => {
    // The bound: a One Euro filter lags a steady pen by under 1 / (2π beta).
    for (const speed of [50, 300, 1000, 3000]) {
      for (const stylus of [true, false]) {
        const samples = run(speed, stylus ? STYLUS_HZ : MOUSE_HZ, 400, { stylus });
        const end = build(samples).points().slice(-1)[0]!;
        const tip = samples.slice(-1)[0]!;
        const bound = 1 / (2 * Math.PI * (stylus ? STYLUS_FILTER : POINTER_FILTER).beta);
        expect(Math.hypot(end[0] - tip.x, end[1] - tip.y)).toBeLessThanOrEqual(bound + 0.05);
      }
    }
    expect(1 / (2 * Math.PI * STYLUS_FILTER.beta)).toBeLessThan(0.3);
    expect(1 / (2 * Math.PI * POINTER_FILTER.beta)).toBeLessThan(1.5);
  });

  it("keeps its thresholds in screen pixels at any zoom", () => {
    // At 2× zoom a page unit is two CSS px: the same hand makes the same stroke, scaled.
    const samples = run(300, STYLUS_HZ, 300);
    const half = samples.map((s) => ({ ...s, x: s.x / 2, y: s.y / 2 }));
    const near = build(samples).points();
    const zoomed = build(half, { unit: 0.5 }).points();
    expect(zoomed.length).toBe(near.length);
    zoomed.forEach((p, i) => {
      expect(p[0] * 2).toBeCloseTo(near[i][0], 6);
      expect(p[1] * 2).toBeCloseTo(near[i][1], 6);
    });
  });

  it("keeps the cusps of small quick handwriting", () => {
    // A "w" 6 CSS px high written in a quarter second, and an "n": its stem
    // down, back up the stem, over the hump.
    const w: [number, number][] = [[0, 0], [1.5, 6], [3, 1], [4.5, 6], [6, 0]];
    const n: [number, number][] = [[0, 0], [0, 6], [0, 2], [1.5, 0.3], [3, 1], [3.4, 6]];
    for (const letter of [w, n]) {
      const stylus = build(write(letter, 60, STYLUS_HZ)).finish();
      for (const vertex of letter) expect(reach(stylus, vertex)).toBeLessThanOrEqual(0.5);
      // A mouse is filtered harder: a 12 px letter at a mouse's pace keeps its corners within a pixel.
      const big = letter.map(([x, y]): [number, number] => [2 * x, 2 * y]);
      const mouse = build(write(big, 150, MOUSE_HZ, false)).finish();
      for (const vertex of big) expect(reach(mouse, vertex)).toBeLessThanOrEqual(1);
    }
  });

  it("returns final points but the last SETTLING", () => {
    const builder = new StrokeBuilder(TUNING);
    const samples = write([[0, 0], [20, 30], [40, 0], [40, 40]], 150, STYLUS_HZ);
    let before: InkPoint[] = [];
    for (const sample of samples) {
      builder.add(sample);
      const now = builder.points();
      expect(now.slice(0, before.length - SETTLING)).toEqual(before.slice(0, before.length - SETTLING));
      before = now;
    }
    expect(SETTLING).toBe(1);
  });

  it("spaces its points at least MIN_STEP_PX apart and drops repeated samples", () => {
    const samples = run(20, STYLUS_HZ, 1000);
    const points = build(samples).points();
    for (let i = 1; i < points.length - SETTLING; i++) {
      expect(Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1])).toBeGreaterThanOrEqual(MIN_STEP_PX - 1e-9);
    }
    // A pen resting where it ended, its sensor trembling below DEDUPE_PX: nothing is added.
    const moving = run(60, STYLUS_HZ, 500);
    const end = moving.slice(-1)[0]!;
    const resting = Array.from({ length: 30 }, (_, i): InkSample => ({ ...end, x: end.x + (i % 2) * DEDUPE_PX * 0.5, t: end.t + (i + 1) * 8 }));
    expect(build([...moving, ...resting]).points()).toEqual(build(moving).points());
  });

  it("previews up to the pen's true tip and through predicted samples", () => {
    const samples = run(600, STYLUS_HZ, 200);
    const builder = build(samples);
    const tip = samples.slice(-1)[0]!;
    const preview = builder.preview();
    expect(preview.slice(-1)[0]!.slice(0, 2)).toEqual([tip.x, tip.y]);
    expect(preview.slice(0, builder.points().length)).toEqual(builder.points());
    const ahead = { ...tip, x: tip.x + 5, y: tip.y + 2, t: tip.t + 8 };
    expect(builder.preview([ahead]).slice(-1)[0]!.slice(0, 2)).toEqual([ahead.x, ahead.y]);
    // Predicted samples go to the preview only: the stroke itself is unchanged.
    expect(builder.finish().slice(-1)[0]!.slice(0, 2)).toEqual([tip.x, tip.y]);
  });

  it("does not read samples a browser stamps alike as a burst of speed", () => {
    // A slow mouse stroke sampled every 4 ms, once stamped truly and once in
    // batches of four sharing one stamp (coalesced samples stamped alike).
    const slow = run(150, 250, 600, { stylus: false });
    const batched = slow.map((sample, i) => ({ ...sample, t: Math.floor(i / 4) * 16 }));
    const middle = (points: InkPoint[]) => points.slice(Math.floor(points.length / 3), Math.ceil((2 * points.length) / 3));
    const mean = (points: InkPoint[]) => points.reduce((sum, p) => sum + p[2], 0) / points.length;
    const honest = mean(middle(build(slow).finish()));
    const alike = mean(middle(build(batched).finish()));
    // A slow fountain stroke stays wide: a burst would read as fast and thin.
    expect(honest).toBeGreaterThan(0.55);
    expect(alike).toBeGreaterThan(0.55);
    expect(Math.abs(alike - honest)).toBeLessThan(0.08);
    for (const [x, y, p] of build(batched).finish()) expect(Number.isFinite(x + y + p)).toBe(true);
  });

  it("is deterministic and reads no clock", () => {
    const now = vi.spyOn(Date, "now");
    const perf = vi.spyOn(performance, "now");
    const samples = write([[0, 0], [30, 10], [10, 40]], 120, STYLUS_HZ).map((s, i) => ({ ...s, pressure: 0.3 + 0.4 * Math.abs(Math.sin(i / 5)) }));
    const a = build(samples);
    const b = build(samples);
    expect(a.finish()).toEqual(b.finish());
    expect(a.preview()).toEqual(b.preview());
    expect(now).not.toHaveBeenCalled();
    expect(perf).not.toHaveBeenCalled();
    now.mockRestore();
    perf.mockRestore();
  });

  it("makes a tap a dot at an honest width", () => {
    const tap = build([{ x: 50, y: 60, pressure: 0, t: 0, stylus: false }]);
    expect(tap.isTap()).toBe(true);
    expect(tap.finish()).toEqual([[50, 60, 0.5]]);
    const wobble = build([0, 0.4, -0.3, 0.8].map((d, i): InkSample => ({ x: 50 + d, y: 60 - d / 2, pressure: 0, t: i * 8, stylus: false })));
    expect(wobble.finish()).toEqual([[50, 60, 0.5]]);
    const pen = build([0.4, 0.6, 0.8].map((p, i): InkSample => ({ x: 50, y: 60 + i * 0.2, pressure: p, t: i * 4, stylus: true })));
    expect(pen.finish()).toHaveLength(1);
    expect(pen.finish()[0][2]).toBeCloseTo(0.6, 6);
    expect(build([], {}).finish()).toEqual([]);
  });
});

describe("StrokeBuilder: pressure and tips", () => {
  const varied = (t: number) => 0.2 + 0.6 * Math.abs(Math.sin(t / 40));

  it("stores the even 0.5 under the ballpoint and for every style but the pen", () => {
    for (const stylus of [true, false]) {
      const samples = run(300, STYLUS_HZ, 300, { stylus, pressure: stylus ? varied : undefined });
      expect(build(samples, { tip: "ball" }).finish().every((p) => p[2] === 0.5)).toBe(true);
      for (const style of ["marker", "dashed", "arrow"] as const) {
        expect(build(samples, { style }).finish().every((p) => p[2] === 0.5)).toBe(true);
        expect(build(samples, { style }).preview().every((p) => p[2] === 0.5)).toBe(true);
      }
    }
  });

  it("gives a finger or a mouse a mild speed response and tapered ends under the fountain pen", () => {
    const { slow, fast, floor } = TIP_SHAPE.fountain;
    // Slow, then fast, then slow again.
    const samples = [
      ...write([[0, 0], [40, 0]], 600, MOUSE_HZ, false),
      ...write([[40, 0], [400, 0]], 500, MOUSE_HZ, false, 600).slice(1),
      ...write([[400, 0], [440, 0]], 600, MOUSE_HZ, false, 1100).slice(1),
    ];
    const finished = build(samples).finish();
    const body = finished.filter((p) => p[0] > 12 && p[0] < 428);
    for (const p of body) {
      expect(p[2]).toBeGreaterThanOrEqual(fast - 1e-9);
      expect(p[2]).toBeLessThanOrEqual(slow + 1e-9);
    }
    expect(slow).toBeLessThanOrEqual(0.65);
    expect(fast).toBeGreaterThanOrEqual(0.35);
    // Faster in the middle: finer there than where it went slowly.
    const at = (x: number) => finished.reduce((best, p) => (Math.abs(p[0] - x) < Math.abs(best[0] - x) ? p : best))[2];
    expect(at(220)).toBeLessThan(at(25) - 0.1);
    // Both ends taper below the body.
    expect(finished[0][2]).toBeCloseTo(slow * floor, 2);
    expect(finished.slice(-1)[0]![2]).toBeLessThan(Math.min(...body.map((p) => p[2])));
    // The ballpoint stays even on the same stroke.
    expect(build(samples, { tip: "ball" }).finish().every((p) => p[2] === 0.5)).toBe(true);
  });

  it("spreads a brush over the whole range with longer tapers", () => {
    const samples = [
      ...write([[0, 0], [60, 0]], 900, MOUSE_HZ, false),
      ...write([[60, 0], [600, 0]], 450, MOUSE_HZ, false, 900).slice(1),
    ];
    const brush = build(samples, { tip: "brush" }).finish();
    const pressures = brush.map((p) => p[2]);
    expect(Math.max(...pressures)).toBeGreaterThan(0.85);
    expect(Math.min(...pressures)).toBeLessThan(0.15);
    expect(TIP_SHAPE.brush.taper).toBeGreaterThan(TIP_SHAPE.fountain.taper);
  });

  it("smooths a stylus's pressure yet reaches its plateau, through the pressure curve", () => {
    // Pressed lightly, then firmly from 100 ms on.
    const step = run(200, STYLUS_HZ, 400, { pressure: (t) => (t < 100 ? 0.2 : 0.8) });
    const builder = build(step);
    const points = builder.finish();
    const after = (ms: number) => points[step.findIndex((s) => s.t >= ms)][2];
    expect(points[0][2]).toBeCloseTo(0.2, 6);
    // No jump at the step…
    expect(points.find((p) => p[2] > 0.25)![2]).toBeLessThan(0.6);
    // …but the plateau within a tenth of a second, and no taper on a stylus's ends.
    expect(after(200)).toBeGreaterThan(0.79);
    expect(points.slice(-1)[0]![2]).toBeGreaterThan(0.79);
    // One sensor spike barely shows.
    const spike = build(run(200, STYLUS_HZ, 300, { pressure: (t) => (Math.abs(t - 150) < 1 ? 1 : 0.5) })).finish();
    expect(Math.max(...spike.map((p) => p[2]))).toBeLessThan(0.75);
    // The curve bends the reading as `strokePressure` does.
    for (const curve of ["light", "firm"] as const) {
      const plateau = build(run(200, STYLUS_HZ, 400, { pressure: () => 0.4 }), { curve }).finish().slice(-1)[0]![2];
      expect(plateau).toBeCloseTo(strokePressure("pen", 0.4, curve), 3);
    }
  });

  it("carries a stylus's last reading over samples without one", () => {
    const samples = run(200, STYLUS_HZ, 200, { pressure: (t) => (t > 50 ? 0 : 0.7) });
    expect(build(samples).finish().slice(-1)[0]![2]).toBeCloseTo(0.7, 3);
  });

  it("stores finished strokes the layer keeps as they are, for every tip", () => {
    const samples = write([[0, 0], [30, 40], [60, 0]], 200, STYLUS_HZ).map((s) => ({ ...s, pressure: 0.6 }));
    for (const tip of ["ball", "fountain", "brush"] as PenTip[]) {
      const mark: InkMark = { kind: "ink", color: "red", width: 2, points: build(samples, { tip }).finish() };
      const stored = finishStroke(mark, [600, 800]);
      expect(stored.points.length).toBeGreaterThan(2);
      expect(stored.points[0].slice(0, 2)).toEqual([0, 0]);
      expect(stored.points.slice(-1)[0]!.slice(0, 2)).toEqual([60, 0]);
    }
  });
});

describe("WetInk", () => {
  type Call = string;
  const recorder = () => {
    const calls: Call[] = [];
    const ctx = {
      save: () => calls.push("save"),
      restore: () => calls.push("restore"),
      scale: (x: number, y: number) => calls.push(`scale ${x} ${y}`),
      translate: (x: number, y: number) => calls.push(`translate ${x} ${y}`),
      clearRect: (x: number, y: number, w: number, h: number) => calls.push(`clearRect ${x} ${y} ${w} ${h}`),
      beginPath: () => calls.push("beginPath"),
      moveTo: (x: number, y: number) => calls.push(`moveTo ${x} ${y}`),
      lineTo: (x: number, y: number) => calls.push(`lineTo ${x} ${y}`),
      quadraticCurveTo: (a: number, b: number, c: number, d: number) => calls.push(`curve ${a} ${b} ${c} ${d}`),
      stroke: () => calls.push("stroke"),
      fillRect: () => calls.push("fillRect"),
      fillText: () => calls.push("fillText"),
      setLineDash: (segments: number[]) => calls.push(`dash ${segments.join(",")}`),
      lineWidth: 0,
      lineCap: "butt",
      lineJoin: "miter",
      strokeStyle: "",
      fillStyle: "",
      globalAlpha: 1,
      globalCompositeOperation: "source-over",
      font: "",
      textBaseline: "alphabetic",
    };
    return { ctx: ctx as unknown as WetPaint, calls };
  };
  const frames = () => {
    const queue = new Map<number, () => void>();
    let next = 1;
    const scheduler: FrameScheduler = {
      request: (paint) => { queue.set(next, paint); return next++; },
      cancel: (id) => { queue.delete(id); },
    };
    const tick = () => {
      const due = [...queue.values()];
      queue.clear();
      for (const paint of due) paint();
    };
    return { scheduler, tick, pending: () => queue.size };
  };
  const stroke = (extra: Partial<InkMark> = {}): InkMark => ({ kind: "ink", color: "blue", width: 2, points: [[10, 10, 0.5], [20, 15, 0.6], [30, 12, 0.4]], ...extra });

  it("paints at most once per frame, the newest mark, as drawMark draws it", () => {
    const { ctx, calls } = recorder();
    const { scheduler, tick, pending } = frames();
    const wet = new WetInk(ctx, { scale: 2, dx: 5, dy: 7, scheduler });
    wet.show(stroke({ points: [[0, 0, 0.5]] }));
    wet.show(stroke());
    expect(pending()).toBe(1);
    expect(calls).toEqual([]);
    tick();
    const reference = recorder();
    drawMark(reference.ctx as Paint, stroke());
    // Its own transform around exactly the drawing the layer gives the mark.
    expect(calls).toEqual(["save", "translate 5 7", "scale 2 2", ...reference.calls, "restore"]);
    expect(pending()).toBe(0);
  });

  it("clears what the last frame drew before the next, padded past the line and an arrow's head", () => {
    const { ctx, calls } = recorder();
    const { scheduler, tick } = frames();
    const wet = new WetInk(ctx, { scale: 2, scheduler });
    const arrow = stroke({ style: "arrow" });
    wet.show(arrow);
    tick();
    const box = wet.bounds(arrow)!;
    calls.length = 0;
    wet.show(stroke({ points: [[40, 40, 0.5], [50, 50, 0.5]] }));
    tick();
    expect(calls[0]).toBe(`clearRect ${box.join(" ")}`);
    // The box holds the head's wings and the line's width beyond them.
    const pad = WET_PAD_PX + 2 * 2;
    expect(box[0]).toBeLessThanOrEqual(2 * 10 - pad);
    const head = 2 * 2 * 5;
    expect(box[0] + box[2]).toBeGreaterThanOrEqual(2 * 30 + pad);
    expect(box[1]).toBeLessThanOrEqual(2 * 12 - head * Math.sin(0.5));
  });

  it("draws every ink style and a snapped shape", () => {
    for (const mark of [stroke({ style: "marker", width: 10 }), stroke({ style: "dashed" }), stroke({ style: "arrow" }), stroke({ points: [[0, 0, 0.5], [10, 0, 0.5], [10, 0, 0.5], [10, 10, 0.5], [10, 10, 0.5], [0, 0, 0.5]] })]) {
      const { ctx, calls } = recorder();
      const wet = new WetInk(ctx, { scheduler: frames().scheduler });
      wet.show(mark);
      wet.flush();
      const reference = recorder();
      drawMark(reference.ctx as Paint, mark);
      expect(calls.slice(3, -1)).toEqual(reference.calls);
    }
  });

  it("flushes at once, clears at the end, and does nothing once dropped", () => {
    const { ctx, calls } = recorder();
    const { scheduler, tick, pending } = frames();
    const wet = new WetInk(ctx, { scheduler });
    wet.show(stroke());
    wet.flush();
    expect(pending()).toBe(0);
    expect(calls).toContain("stroke");
    const box = wet.bounds(stroke())!;
    calls.length = 0;
    wet.show(stroke());
    wet.clear();
    expect(pending()).toBe(0);
    expect(calls).toEqual([`clearRect ${box.join(" ")}`]);
    tick();
    wet.clear();
    expect(calls).toHaveLength(1);
    wet.drop();
    wet.show(stroke());
    wet.flush();
    tick();
    expect(calls).toHaveLength(1);
  });

  it("redraws the shown stroke where a new transform puts it", () => {
    const { ctx, calls } = recorder();
    const { scheduler, tick } = frames();
    const wet = new WetInk(ctx, { scheduler });
    wet.show(stroke());
    tick();
    const old = wet.bounds(stroke())!;
    calls.length = 0;
    wet.setTransform(3, 1, 1);
    tick();
    expect(calls[0]).toBe(`clearRect ${old.join(" ")}`);
    expect(calls).toContain("scale 3 3");
  });
});
