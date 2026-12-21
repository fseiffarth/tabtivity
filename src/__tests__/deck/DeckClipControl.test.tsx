/**
 * The speaker's live controls for the clip between two slides
 * (`lib/viewers/deck/clipControl`): pause, restart, 5 s jumps, speed.
 *
 * Decisions encoded: a jump is a position plus a counter, so each window
 * applies it once and both copies land on the same frame; pausing a video
 * carries the speaker's frame; play on a finished clip plays it again; a GIF
 * only restarts (its frames decode in order); a paused clip that ends itself
 * does not move the talk on; the keys reach the clip from either window and
 * from the overview grid.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render } from "@testing-library/react";
import type { Interstitial } from "../../lib/viewers/deck/model";
import {
  CLIP_PLAYING,
  type ClipControl,
  type ClipPosition,
  clipAfter,
  clipSeekTo,
  clipTime,
  nextRate,
  rateLabel,
} from "../../lib/viewers/deck/clipControl";
import { keyToAction } from "../../lib/viewers/deck/present";
import { navCommand, presenterKey } from "../../components/embed/deck/presenter/presenterLogic";

const read = vi.fn();
vi.mock("../../lib/files/fileAccess", () => ({
  readFileBytes: (...a: unknown[]) => read(...a),
}));

import { fake, install, next } from "../helpers/fakeMedia";
import { VideoInterstitialView } from "../../components/embed/deck/VideoInterstitialView";

const at = (posMs: number, ended = false): ClipPosition => ({ posMs, startMs: 1000, endMs: 11000, ended });

describe("clipAfter", () => {
  it("pausing a video carries the speaker's frame; playing again does not jump", () => {
    const paused = clipAfter(CLIP_PLAYING, "toggle", at(4200), true);
    expect(paused).toEqual({ paused: true, rate: 1, seek: { n: 1, ms: 4200 } });
    const resumed = clipAfter(paused, "toggle", at(4200), true);
    expect(resumed).toEqual({ paused: false, rate: 1, seek: { n: 1, ms: 4200 } });
  });

  it("pausing a GIF sends no position", () => {
    expect(clipAfter(CLIP_PLAYING, "toggle", at(4200), false)).toEqual({ paused: true, rate: 1, seek: null });
  });

  it("play on a finished clip plays it again from its start", () => {
    expect(clipAfter(CLIP_PLAYING, "toggle", at(11000, true), true)).toEqual({ paused: false, rate: 1, seek: { n: 1, ms: 1000 } });
  });

  it("restart jumps to the start and plays, counting the jump", () => {
    const ctl: ClipControl = { paused: true, rate: 2, seek: { n: 3, ms: 5000 } };
    expect(clipAfter(ctl, "restart", at(5000), false)).toEqual({ paused: false, rate: 2, seek: { n: 4, ms: 1000 } });
  });

  it("jumps 5 s on a video, inside its trim, and not at all on a GIF", () => {
    expect(clipAfter(CLIP_PLAYING, "forward", at(4000), true).seek).toEqual({ n: 1, ms: 9000 });
    expect(clipAfter(CLIP_PLAYING, "forward", at(9000), true).seek).toEqual({ n: 1, ms: 11000 });
    expect(clipAfter(CLIP_PLAYING, "back", at(3000), true).seek).toEqual({ n: 1, ms: 1000 });
    expect(clipAfter(CLIP_PLAYING, "back", at(3000), false)).toBe(CLIP_PLAYING);
    expect(clipAfter(CLIP_PLAYING, "back", null, true)).toBe(CLIP_PLAYING);
  });

  it("a jump keeps a paused clip paused", () => {
    const paused: ClipControl = { paused: true, rate: 1, seek: null };
    expect(clipAfter(paused, "forward", at(2000), true)).toEqual({ paused: true, rate: 1, seek: { n: 1, ms: 7000 } });
  });

  it("steps the speed and holds at the ends", () => {
    expect(clipAfter(CLIP_PLAYING, "faster", null, false).rate).toBe(1.25);
    expect(clipAfter(CLIP_PLAYING, "slower", null, false).rate).toBe(0.75);
    expect(nextRate(4, 1)).toBe(4);
    expect(nextRate(0.25, -1)).toBe(0.25);
    expect(nextRate(1.1, 1)).toBe(1.25);
    expect(nextRate(1.1, -1)).toBe(1);
  });

  it("the scrubber clamps to the clip", () => {
    expect(clipSeekTo(CLIP_PLAYING, 50000, at(0)).seek).toEqual({ n: 1, ms: 11000 });
    expect(clipSeekTo(CLIP_PLAYING, -5, null).seek).toEqual({ n: 1, ms: 0 });
  });

  it("labels", () => {
    expect(rateLabel(1.5)).toBe("1.5×");
    expect(rateLabel(0.25)).toBe("0.25×");
    expect(clipTime(65_400)).toBe("1:05");
  });
});

describe("clip keys", () => {
  const ctx = { help: false, grid: false, blank: null, goto: "", pick: 0, slideCount: 5, toolArmed: false };

  it("are shared, so the audience window forwards them", () => {
    expect(keyToAction("k")).toEqual({ kind: "clip", op: "toggle" });
    expect(keyToAction("R")).toEqual({ kind: "clip", op: "restart" });
    expect(keyToAction("j")).toEqual({ kind: "clip", op: "back" });
    expect(keyToAction("l")).toEqual({ kind: "clip", op: "forward" });
    expect(keyToAction("[")).toEqual({ kind: "clip", op: "slower" });
    expect(keyToAction("]")).toEqual({ kind: "clip", op: "faster" });
    expect(navCommand({ kind: "clip", op: "toggle" }, "black")).toEqual({ kind: "clip", op: "toggle" });
  });

  it("act from the overview grid too", () => {
    expect(presenterKey("k", { ...ctx, grid: true })).toEqual({ kind: "clip", op: "toggle" });
    expect(presenterKey("]", ctx)).toEqual({ kind: "clip", op: "faster" });
  });
});

// --- the video element ------------------------------------------------------

function clip(extra: Partial<Interstitial> = {}): Interstitial {
  return { id: "v1", src: "clips/run.mp4", fit: "contain", background: "#101010", advance: { on: "manual" }, poster: 0, ...extra };
}

const flush = () => act(async () => void (await Promise.resolve()));
const frame = () => act(async () => void vi.advanceTimersByTime(20));

function view(c: Interstitial, control: ClipControl) {
  const onEnded = vi.fn();
  const el = (ctl: ClipControl) => (
    <VideoInterstitialView clip={c} url="blob:v" failed={false} deckPath="t.tabdeck.json" scope={null} sound={false} onEnded={onEnded} control={ctl} />
  );
  const out = render(el(control));
  const video = out.container.querySelector("video") as HTMLVideoElement;
  return { video, onEnded, update: (ctl: ClipControl) => out.rerender(el(ctl)) };
}

describe("a video under the speaker's controls", () => {
  beforeEach(() => {
    install();
    read.mockReset();
    read.mockRejectedValue(new Error("none"));
    next.width = 640;
    next.refuseSound = false;
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("pauses and plays on without restarting", async () => {
    const { video, update } = view(clip(), CLIP_PLAYING);
    await flush();
    fake(video).time = 3;
    update({ paused: true, rate: 1, seek: null });
    expect(fake(video).paused).toBe(true);
    update({ paused: false, rate: 1, seek: null });
    expect(fake(video).paused).toBe(false);
    expect(fake(video).time).toBe(3);
  });

  it("applies a speed and each jump once", async () => {
    const { video, update } = view(clip(), CLIP_PLAYING);
    await flush();
    update({ paused: false, rate: 2, seek: null });
    expect(video.playbackRate).toBe(2);
    update({ paused: false, rate: 2, seek: { n: 1, ms: 6000 } });
    expect(fake(video).time).toBe(6);
    fake(video).time = 7;
    // A re-render with the same jump does not jump again.
    update({ paused: false, rate: 1.5, seek: { n: 1, ms: 6000 } });
    expect(fake(video).time).toBe(7);
  });

  it("a paused clip that ends itself does not move the talk on", async () => {
    const { video, onEnded, update } = view(clip({ advance: { on: "end" }, end: 4000 }), CLIP_PLAYING);
    await flush();
    update({ paused: true, rate: 1, seek: { n: 1, ms: 3900 } });
    expect(fake(video).paused).toBe(true);
    await frame();
    await frame();
    expect(onEnded).not.toHaveBeenCalled();
  });

  it("opens mid-pause holding its frame (an audience window that reloads)", async () => {
    const { video } = view(clip(), { paused: true, rate: 1, seek: null });
    await flush();
    expect(fake(video).paused).toBe(true);
  });
});
