/**
 * Playing a video between two slides (`VideoInterstitialView`) with a fake
 * media element: jsdom has no decoder, so the element's playback state is a
 * small model driven from the test.
 *
 * Decisions encoded: a clip is silent unless asked; it starts at its trim start
 * and ends at its trim end; manual loops forever; an `end` clip advances once,
 * and only in the owning window while the mirroring copy loops on (TODO V #95,
 * extended to video); a clip that cannot play never stops the talk: it shows
 * the saved poster still or a plain card, and an `end` clip moves on after 3 s.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import type { Interstitial } from "../../lib/viewers/deck/model";

const read = vi.fn();
vi.mock("../../lib/files/fileAccess", () => ({
  readFileBytes: (...a: unknown[]) => read(...a),
}));

import { VIDEO_FAIL_ADVANCE_MS, VideoInterstitialView } from "../../components/embed/deck/VideoInterstitialView";

/** What the fake element is doing; one per `<video>`. */
interface Fake {
  time: number;
  duration: number;
  paused: boolean;
  ended: boolean;
  muted: boolean;
  width: number;
  plays: number;
}
/** What the next fake element is born with / does. */
const next = { width: 640, refuseSound: false };
const fakes = new WeakMap<HTMLMediaElement, Fake>();
const fake = (el: Element | null): Fake => {
  const f = fakes.get(el as HTMLMediaElement);
  if (!f) throw new Error("no fake");
  return f;
};

function install() {
  const proto = HTMLMediaElement.prototype;
  const state = (el: HTMLMediaElement): Fake => {
    let f = fakes.get(el);
    if (!f) {
      f = { time: 0, duration: 10, paused: true, ended: false, muted: true, width: next.width, plays: 0 };
      fakes.set(el, f);
    }
    return f;
  };
  const def = (name: string, desc: PropertyDescriptor) => Object.defineProperty(proto, name, { configurable: true, ...desc });
  def("currentTime", {
    get(this: HTMLMediaElement) {
      return state(this).time;
    },
    set(this: HTMLMediaElement, v: number) {
      const f = state(this);
      f.time = v;
      f.ended = v >= f.duration;
    },
  });
  def("duration", { get: function (this: HTMLMediaElement) { return state(this).duration; } });
  def("paused", { get: function (this: HTMLMediaElement) { return state(this).paused; } });
  def("ended", { get: function (this: HTMLMediaElement) { return state(this).ended; } });
  // `videoWidth` lives on the video element's own prototype in jsdom.
  Object.defineProperty(HTMLVideoElement.prototype, "videoWidth", {
    configurable: true,
    get(this: HTMLMediaElement) {
      return state(this).width;
    },
  });
  def("readyState", { get: function (this: HTMLMediaElement) { return 4; } });
  def("muted", {
    get(this: HTMLMediaElement) {
      return state(this).muted;
    },
    set(this: HTMLMediaElement, v: boolean) {
      state(this).muted = v;
    },
  });
  proto.play = function (this: HTMLMediaElement) {
    const f = state(this);
    f.plays += 1;
    if (!f.muted && next.refuseSound) {
      return Promise.reject(Object.assign(new Error("no gesture"), { name: "NotAllowedError" }));
    }
    f.paused = false;
    return Promise.resolve();
  };
  proto.pause = function (this: HTMLMediaElement) {
    state(this).paused = true;
  };
}

function clip(extra: Partial<Interstitial> = {}): Interstitial {
  return {
    id: "v1",
    src: "clips/run.mp4",
    fit: "contain",
    background: "#101010",
    advance: { on: "manual" },
    poster: 0,
    ...extra,
  };
}

const flush = () => act(async () => void (await Promise.resolve()));
/** Let one rAF-driven check run. */
const frame = () => act(async () => void vi.advanceTimersByTime(20));

function view(c: Interstitial, props: Partial<Parameters<typeof VideoInterstitialView>[0]> = {}) {
  const onEnded = vi.fn();
  const out = render(
    <VideoInterstitialView clip={c} url="blob:v" failed={false} deckPath="talk.tabdeck.json" scope={null} sound={false} onEnded={onEnded} {...props} />,
  );
  const video = out.container.querySelector("video");
  return { ...out, onEnded, video };
}

beforeEach(() => {
  install();
  read.mockReset();
  read.mockRejectedValue(new Error("none"));
  next.width = 640;
  next.refuseSound = false;
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a playing clip", () => {
  it("starts at its trim start, silent", async () => {
    const { video } = view(clip({ start: 2500 }));
    await flush();
    expect(fake(video).time).toBe(2.5);
    expect(fake(video).paused).toBe(false);
    expect(fake(video).muted).toBe(true);
  });

  it("plays sound only when asked, and follows the toggle without restarting", async () => {
    const { video, rerender, onEnded } = view(clip(), { sound: true });
    await flush();
    expect(fake(video).muted).toBe(false);
    const plays = fake(video).plays;
    rerender(
      <VideoInterstitialView clip={clip()} url="blob:v" failed={false} deckPath="p" scope={null} sound={false} onEnded={onEnded} />,
    );
    expect(fake(video).muted).toBe(true);
    expect(fake(video).plays).toBe(plays);
  });

  it("falls back to a silent picture when the webview refuses sound", async () => {
    next.refuseSound = true;
    const { video, container } = view(clip(), { sound: true });
    await flush();
    await flush();
    expect(container.querySelector("video")).toBe(video);
    expect(fake(video).muted).toBe(true);
    expect(fake(video).paused).toBe(false);
  });

  it("an `end` clip advances once, at its trim end, then holds", async () => {
    const { video, onEnded } = view(clip({ advance: { on: "end" }, end: 4000 }));
    await flush();
    fake(video).time = 3.9;
    await frame();
    expect(onEnded).not.toHaveBeenCalled();
    fake(video).time = 4.0;
    await frame();
    await frame();
    expect(onEnded).toHaveBeenCalledTimes(1);
    expect(fake(video).paused).toBe(true);
  });

  it("`end-after` plays the clip that many times, then advances", async () => {
    const { video, onEnded } = view(clip({ advance: { on: "end-after", loops: 2 }, start: 1000 }));
    await flush();
    fake(video).time = 10;
    fake(video).ended = true;
    fake(video).paused = true;
    await frame();
    expect(onEnded).not.toHaveBeenCalled();
    expect(fake(video).time).toBe(1);
    expect(fake(video).paused).toBe(false);
    fake(video).time = 10;
    fake(video).ended = true;
    fake(video).paused = true;
    await frame();
    expect(onEnded).toHaveBeenCalledTimes(1);
  });

  it("a manual clip loops and never ends the stop itself", async () => {
    const { video, onEnded } = view(clip({ advance: { on: "manual" } }));
    await flush();
    for (let i = 0; i < 3; i += 1) {
      fake(video).time = 10;
      fake(video).ended = true;
      fake(video).paused = true;
      await frame();
      expect(fake(video).time).toBe(0);
    }
    expect(onEnded).not.toHaveBeenCalled();
  });

  it("only the owning window advances: the mirroring copy loops on (V #95)", async () => {
    const owner = view(clip({ advance: { on: "end" } }), { drivesAdvance: true });
    const mirror = view(clip({ advance: { on: "end" } }), { drivesAdvance: false });
    await flush();
    for (const v of [owner, mirror]) {
      fake(v.video).time = 10;
      fake(v.video).ended = true;
      fake(v.video).paused = true;
    }
    await frame();
    expect(owner.onEnded).toHaveBeenCalledTimes(1);
    expect(mirror.onEnded).not.toHaveBeenCalled();
    expect(fake(mirror.video).time).toBe(0);
    expect(fake(mirror.video).paused).toBe(false);
  });
});

describe("a clip that cannot play", () => {
  it("shows a plain card with the file name when there is no saved poster", async () => {
    view(clip({ advance: { on: "manual" } }), { url: undefined, failed: true });
    await flush();
    expect(screen.getByText("run.mp4")).toBeTruthy();
  });

  it("shows the saved poster still from the deck's own folder", async () => {
    read.mockResolvedValue(new Uint8Array([137, 80, 78, 71]));
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:poster");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const { container } = view(clip(), { url: undefined, failed: true, deckPath: "decks/talk.tabdeck.json" });
    await flush();
    await flush();
    expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:poster");
    expect(read).toHaveBeenCalledWith("decks/talk.tex-figures/v1-poster.png", null);
    vi.restoreAllMocks();
  });

  it("moves an `end` clip on after 3 s, and leaves a manual one for the click", async () => {
    const ending = view(clip({ advance: { on: "end" } }), { url: undefined, failed: true });
    const manual = view(clip({ advance: { on: "manual" } }), { url: undefined, failed: true });
    await act(async () => void vi.advanceTimersByTime(VIDEO_FAIL_ADVANCE_MS - 100));
    expect(ending.onEnded).not.toHaveBeenCalled();
    await act(async () => void vi.advanceTimersByTime(200));
    expect(ending.onEnded).toHaveBeenCalledTimes(1);
    await act(async () => void vi.advanceTimersByTime(60_000));
    expect(manual.onEnded).not.toHaveBeenCalled();
  });

  it("does not advance from the mirroring window", async () => {
    const mirror = view(clip({ advance: { on: "end" } }), { url: undefined, failed: true, drivesAdvance: false });
    await act(async () => void vi.advanceTimersByTime(10_000));
    expect(mirror.onEnded).not.toHaveBeenCalled();
  });

  it("a decode error from the element turns into the card", async () => {
    const { video, container } = view(clip({ advance: { on: "end" } }));
    await flush();
    await act(async () => void video!.dispatchEvent(new Event("error")));
    expect(container.querySelector("video")).toBeNull();
    expect(screen.getByText("run.mp4")).toBeTruthy();
  });

  it("sound but no picture is a clip that cannot play", async () => {
    next.width = 0;
    const { container } = view(clip());
    await flush();
    expect(container.querySelector("video")).toBeNull();
    expect(screen.getByText("run.mp4")).toBeTruthy();
  });
});

describe("loading", () => {
  it("shows the loading note while the clip is read", () => {
    view(clip(), { url: undefined });
    expect(screen.getByText("Loading animation…")).toBeTruthy();
  });
});
