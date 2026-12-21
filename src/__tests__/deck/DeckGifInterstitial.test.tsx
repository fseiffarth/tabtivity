/**
 * GIF interstitials: which clips a window holds (`gifWindow`), how many passes
 * `InterstitialView` plays before it hands the stop on, and the card a clip that
 * cannot play shows instead of loading forever.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { type Deck, type Interstitial, type Slide, blankSlide, clipTextColor, emptyDeck, sequence } from "../../lib/viewers/deck/model";
import { gifWindow } from "../../lib/viewers/deck/present";
import type { DecodedGif, PlayOptions } from "../../components/embed/deck/gifPlayback";

const plays: PlayOptions[] = [];
vi.mock("../../components/embed/deck/gifPlayback", () => ({
  playGif: (_c: HTMLCanvasElement, _g: DecodedGif, opts: PlayOptions) => {
    plays.push(opts);
    return () => {};
  },
}));

import { InterstitialView } from "../../components/embed/deck/DeckSlideView";

function clip(id: string, src: string): Interstitial {
  return { id, src, fit: "contain", background: "#000000", advance: { on: "manual" }, poster: 0 };
}

const GIF: DecodedGif = {
  bytes: new Uint8Array(),
  width: 2,
  height: 2,
  frames: 3,
  durationMs: 300,
  loopCount: 0,
  truncated: false,
};

describe("gifWindow", () => {
  const slides: Slide[] = [0, 1, 2, 3].map((i) => blankSlide(i + 1));
  slides[1] = { ...slides[1], after: clip("g1", "a.gif") };
  slides[2] = { ...slides[2], after: clip("v1", "b.mp4") };
  const deck: Deck = { ...emptyDeck("talk.pdf"), slides };
  const stops = sequence(deck);
  const ids = (i: number) => gifWindow(deck, stops, i).map((c) => c.id);
  const at = (slide: number) => stops.findIndex((s) => s.kind === "slide" && s.slide === slide);

  it("holds a GIF from its slide to one stop past it, and never a video", () => {
    expect(ids(at(0))).toEqual([]);
    expect(ids(at(1))).toEqual(["g1"]);
    expect(ids(at(1) + 1)).toEqual(["g1"]);
    expect(ids(at(2))).toEqual(["g1"]);
    for (let i = 0; i < stops.length; i += 1) expect(ids(i)).not.toContain("v1");
    expect(ids(at(3))).toEqual([]);
  });
});

describe("clipTextColor", () => {
  it("draws dark words on a light clip and white ones on a dark clip", () => {
    expect(clipTextColor("#ffffff")).toBe("#222");
    expect(clipTextColor("#000000")).toBe("#fff");
    expect(clipTextColor("bogus")).toBe("#fff");
  });
});

describe("InterstitialView", () => {
  beforeEach(() => {
    plays.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("advances after the set number of loops, counting passes while it loops", () => {
    const onEnded = vi.fn();
    render(
      <InterstitialView
        gif={GIF}
        src="a.gif"
        fit="contain"
        background="#000"
        advance={{ on: "end-after", loops: 3 }}
        onEnded={onEnded}
      />,
    );
    const opts = plays[plays.length - 1];
    expect(opts.passes).toBe(3);
    opts.onPassEnd?.(1);
    opts.onPassEnd?.(2);
    expect(onEnded).not.toHaveBeenCalled();
    opts.onPassEnd?.(3);
    expect(onEnded).toHaveBeenCalledTimes(1);
  });

  it("a mirroring copy loops forever and never advances", () => {
    const onEnded = vi.fn();
    render(
      <InterstitialView
        gif={GIF}
        src="a.gif"
        fit="contain"
        background="#000"
        advance={{ on: "end" }}
        onEnded={onEnded}
        drivesAdvance={false}
      />,
    );
    const opts = plays[plays.length - 1];
    expect(opts.passes).toBe(Infinity);
    opts.onPassEnd?.(1);
    expect(onEnded).not.toHaveBeenCalled();
  });

  it("names a clip that cannot play and moves an auto-advancing one on", () => {
    vi.useFakeTimers();
    const onEnded = vi.fn();
    render(
      <InterstitialView
        gif={undefined}
        src="anim/p053.gif"
        failed
        fit="contain"
        background="#000"
        advance={{ on: "end" }}
        onEnded={onEnded}
      />,
    );
    expect(screen.getByText("p053.gif")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(onEnded).toHaveBeenCalledTimes(1);
  });
});
