/**
 * Animate mode's ▶ Play and the editor's view of Beamer frames.
 *
 * Decisions encoded: Play runs the slide's builds, the rest of its Beamer
 * frame and the GIF after it, and ends on the next slide's entry so the
 * transition into it is seen; a skipped slide plays its own builds only; the
 * player returns to editing by itself, and Esc ends it early. The rail's
 * frame badges count only talk slides.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { act, render } from "@testing-library/react";
import {
  type Deck,
  type ShapeObject,
  type Slide,
  blankSlide,
  emptyDeck,
  overlaySteps,
} from "../../lib/viewers/deck/model";
import { DeckAnimatePlayer, PLAY_STEP_MS, playPlan } from "../../components/embed/deck/DeckAnimatePlayer";

function slide(page: number, frame?: number, extra: Partial<Slide> = {}): Slide {
  const s = blankSlide(page);
  return { ...s, anchor: { ...s.anchor, ...(frame != null ? { frame } : {}) }, ...extra };
}

function shape(id: string, step: number): ShapeObject {
  return {
    id,
    kind: "shape",
    shape: "rect",
    x: 0.1,
    y: 0.1,
    w: 0.2,
    h: 0.2,
    rot: 0,
    opacity: 1,
    stroke: "#111111",
    strokeWidth: 1,
    build: { step, effect: "fade" },
  };
}

const deckOf = (slides: Slide[]): Deck => ({ ...emptyDeck("talk.pdf"), slides });

describe("playPlan", () => {
  it("runs the builds, then ends on the next slide's entry", () => {
    const deck = deckOf([slide(1, undefined, { objects: [shape("a", 1), shape("b", 2)] }), slide(2), slide(3)]);
    expect(playPlan(deck, 0)).toEqual([
      { kind: "slide", slide: 0, step: 0 },
      { kind: "slide", slide: 0, step: 1 },
      { kind: "slide", slide: 0, step: 2 },
      { kind: "slide", slide: 1, step: 0 },
    ]);
  });

  it("runs on through the rest of a Beamer frame, from the page it starts on", () => {
    const deck = deckOf([slide(1, 1), slide(2, 2), slide(3, 2), slide(4, 2), slide(5, 3)]);
    expect(playPlan(deck, 2).map((s) => s.slide)).toEqual([2, 3, 4]);
  });

  it("includes the GIF after the slide", () => {
    const after = {
      id: "g1",
      src: "a.gif",
      fit: "contain" as const,
      background: "#000000",
      advance: { on: "manual" as const },
      poster: 0,
    };
    const deck = deckOf([slide(1, undefined, { after }), slide(2)]);
    expect(playPlan(deck, 0).map((s) => s.kind)).toEqual(["slide", "interstitial", "slide"]);
  });

  it("plays a skipped slide's own builds only, and the last slide without a next", () => {
    const skipped = deckOf([slide(1, undefined, { skip: true, objects: [shape("a", 1)] }), slide(2)]);
    expect(playPlan(skipped, 0)).toEqual([
      { kind: "slide", slide: 0, step: 0 },
      { kind: "slide", slide: 0, step: 1 },
    ]);
    expect(playPlan(deckOf([slide(1)]), 0)).toEqual([{ kind: "slide", slide: 0, step: 0 }]);
  });
});

describe("overlaySteps", () => {
  it("badges a frame's pages k/n and leaves single slides and skipped ones bare", () => {
    const deck = deckOf([slide(1, 1), slide(2, 2), slide(3, 9, { skip: true }), slide(4, 2), slide(5, 3)]);
    expect(overlaySteps(deck)).toEqual([null, { step: 1, steps: 2 }, null, { step: 2, steps: 2 }, null]);
  });
});

describe("DeckAnimatePlayer", () => {
  afterEach(() => vi.useRealTimers());

  const props = (deck: Deck, onDone: () => void) => ({
    deck,
    slideIndex: 0,
    doc: null,
    metrics: null,
    assets: new Map<string, string>(),
    gifs: new Map(),
    onDone,
  });

  it("steps through the plan and hands back to editing at the end", () => {
    vi.useFakeTimers();
    const onDone = vi.fn();
    const deck = deckOf([slide(1, undefined, { objects: [shape("a", 1)] }), slide(2)]);
    const { container } = render(<DeckAnimatePlayer {...props(deck, onDone)} />);
    expect(container.textContent).toContain("1");
    for (let i = 0; i < 2; i += 1) {
      act(() => {
        vi.advanceTimersByTime(PLAY_STEP_MS);
      });
    }
    expect(onDone).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(PLAY_STEP_MS);
    });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("stops on Esc", () => {
    const onDone = vi.fn();
    render(<DeckAnimatePlayer {...props(deckOf([slide(1), slide(2)]), onDone)} />);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(onDone).toHaveBeenCalled();
  });
});
