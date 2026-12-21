/**
 * The clip between two slides: how a talk hands over to it and from it, and how
 * the editor's rail assigns and moves one.
 *
 * Decisions encoded: a clip never cuts in. The slide before it stays up until
 * the clip has a picture (or, for a file still loading, for a short grace);
 * the clip itself stays up, the same element, beneath the next slide until
 * that one is drawn. The frame and tag are the speaker's (`clipFrame`), never
 * the room's. In the rail a drop on a slide means "after this slide": a file
 * becomes that slide's clip keeping the old clip's settings, a dragged clip
 * moves there and two clips change places, and the file tree's drag reaches
 * the rail through `fileDropZones` (the panes do not see that drag).
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { act, createEvent, fireEvent, render } from "@testing-library/react";
import { useRef } from "react";
import {
  type Deck,
  type Interstitial,
  type Slide,
  assignClip,
  blankSlide,
  clipFromFile,
  emptyDeck,
  isClipPath,
  moveClip,
} from "../../lib/viewers/deck/model";
import { PresentedStop } from "../../components/embed/deck/PresentedStop";
import { DeckRailClip, RAIL_SLIDE_ATTR, railSlideAt, useRailClips } from "../../components/embed/deck/DeckRailClip";
import { fileDropZoneActive, hoverFileDropZone, takeFileDropZone } from "../../lib/files/fileDropZones";
import { gifKey } from "../../components/embed/deck/deckAssets";

function clip(extra: Partial<Interstitial> = {}): Interstitial {
  return { id: "g1", src: "clips/run.gif", fit: "cover", background: "#123456", advance: { on: "end" }, poster: 3, ...extra };
}

function slide(page: number, extra: Partial<Slide> = {}): Slide {
  return { ...blankSlide(page), ...extra };
}

function deckOf(slides: Slide[]): Deck {
  return { ...emptyDeck("talk.pdf"), slides };
}

describe("clip model", () => {
  it("knows a GIF and a video from other files", () => {
    expect(isClipPath("a/run.GIF")).toBe(true);
    expect(isClipPath("a/run.mp4")).toBe(true);
    expect(isClipPath("a/figure.png")).toBe(false);
  });

  it("a replacing file keeps the clip's id, look and ending", () => {
    const next = clipFromFile(clip(), "clips/other.gif");
    expect(next).toMatchObject({ id: "g1", src: "clips/other.gif", fit: "cover", background: "#123456", advance: { on: "end" }, poster: 3 });
  });

  it("a poster does not carry over between a GIF and a video", () => {
    expect(clipFromFile(clip(), "clips/run.mp4").poster).toBe(0);
    expect(clipFromFile(clip({ src: "a.mp4", sound: true }), "b.mp4").sound).toBe(true);
    expect(clipFromFile(clip({ src: "a.mp4", sound: true }), "b.gif").sound).toBeUndefined();
  });

  it("a new clip waits for the speaker on black", () => {
    expect(clipFromFile(undefined, "a.gif")).toMatchObject({ fit: "contain", background: "#000000", advance: { on: "manual" }, poster: 0 });
  });

  it("assigns a file to the slide named, and to no other", () => {
    const slides = [slide(1), slide(2)];
    const out = assignClip(slides, slides[1].id, "a.gif");
    expect(out[0].after).toBeUndefined();
    expect(out[1].after?.src).toBe("a.gif");
    expect(assignClip(slides, "nope", "a.gif")).toBe(slides);
  });

  it("moves a clip to another slide, whole", () => {
    const slides = [slide(1, { after: clip() }), slide(2)];
    const out = moveClip(slides, slides[0].id, slides[1].id);
    expect(out[0].after).toBeUndefined();
    expect(out[1].after).toEqual(clip());
  });

  it("two clips change places, so a drop never loses one", () => {
    const a = clip({ id: "a" });
    const b = clip({ id: "b", src: "b.mp4" });
    const slides = [slide(1, { after: a }), slide(2, { after: b })];
    const out = moveClip(slides, slides[0].id, slides[1].id);
    expect(out[0].after).toEqual(b);
    expect(out[1].after).toEqual(a);
  });

  it("leaves the deck alone when there is nothing to move", () => {
    const slides = [slide(1, { after: clip() }), slide(2)];
    expect(moveClip(slides, slides[0].id, slides[0].id)).toBe(slides);
    expect(moveClip(slides, slides[1].id, slides[0].id)).toBe(slides);
    expect(moveClip(slides, slides[0].id, "nope")).toBe(slides);
  });
});

describe("PresentedStop clip hand-over", () => {
  afterEach(() => vi.useRealTimers());

  const deck = () => deckOf([slide(1, { after: clip() }), slide(2)]);

  function show(d: Deck, stop: "slide0" | "clip" | "slide1", props: Partial<Parameters<typeof PresentedStop>[0]> = {}) {
    return (
      <PresentedStop
        deck={d}
        stop={stop === "clip" ? { kind: "interstitial", slide: 0 } : { kind: "slide", slide: stop === "slide0" ? 0 : 1, step: 0 }}
        doc={null}
        metrics={null}
        assets={new Map()}
        gifs={new Map()}
        {...props}
      />
    );
  }

  it("keeps the slide up under a clip that has no picture yet, then brings the clip in", () => {
    vi.useFakeTimers();
    const d = deck();
    const { container, rerender } = render(show(d, "slide0"));
    rerender(show(d, "clip"));
    // The slide being left is still there, and the clip is not in yet.
    expect(container.querySelector(".deck-stop-out")).not.toBeNull();
    expect(container.querySelector(".deck-clip-box")).not.toBeNull();
    expect(container.querySelector(".deck-clip-box.is-in")).toBeNull();
    // The file is still loading: after the grace its loading card comes in.
    act(() => {
      vi.advanceTimersByTime(360);
    });
    expect(container.querySelector(".deck-clip-box.is-in")).not.toBeNull();
    expect(container.querySelector(".deck-stop-out.is-going")).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(container.querySelector(".deck-stop-out")).toBeNull();
    expect(container.querySelector(".deck-clip-box.is-in")).not.toBeNull();
  });

  it("brings a clip with a picture in at once", () => {
    vi.useFakeTimers();
    const d = deck();
    // A clip that cannot play shows its card: that is its picture.
    const failed = { failedGifs: new Set([gifKey(clip())]) };
    const { container, rerender } = render(show(d, "slide0", failed));
    rerender(show(d, "clip", failed));
    expect(container.querySelector(".deck-clip-box.is-in")).not.toBeNull();
    expect(container.querySelector(".deck-stop-out.is-going")).not.toBeNull();
  });

  it("keeps the clip, the same element, beneath the next slide until it is in", () => {
    vi.useFakeTimers();
    const d = deck();
    const failed = { failedGifs: new Set([gifKey(clip())]) };
    const { container, rerender } = render(show(d, "clip", failed));
    const layer = container.querySelector(".deck-clip-layer");
    expect(layer).not.toBeNull();
    expect(layer?.classList.contains("is-out")).toBe(false);
    rerender(show(d, "slide1", failed));
    // Not remounted: a remount would restart the clip mid-fade.
    expect(container.querySelector(".deck-clip-layer")).toBe(layer);
    expect(layer?.classList.contains("is-out")).toBe(true);
    // The slide fades in over it, whatever the slide's own transition says.
    expect(container.querySelector(".deck-trans-fade")).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(container.querySelector(".deck-clip-layer")).toBeNull();
  });

  it("a clip being left ends nothing", () => {
    vi.useFakeTimers();
    const d = deck();
    const failed = { failedGifs: new Set([gifKey(clip())]) };
    const onEnded = vi.fn();
    const { rerender } = render(show(d, "clip", { ...failed, drivesAdvance: true, onEnded }));
    rerender(show(d, "slide1", { ...failed, drivesAdvance: true, onEnded }));
    // The failed clip's own 3 s move-on must not fire for the slide after it.
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(onEnded).not.toHaveBeenCalled();
  });

  it("frames the clip for the speaker only", () => {
    const d = deck();
    const room = render(show(d, "clip"));
    expect(room.container.querySelector(".deck-clip-box.is-framed")).toBeNull();
    expect(room.container.querySelector(".deck-clip-tag")).toBeNull();
    room.unmount();
    const speaker = render(show(d, "clip", { clipFrame: true }));
    expect(speaker.container.querySelector(".deck-clip-box.is-framed")).not.toBeNull();
    expect(speaker.container.querySelector(".deck-clip-tag")).not.toBeNull();
  });
});

/** Give an element a place on the page: jsdom lays nothing out. */
function place(el: Element, top: number, height: number, left = 0, width = 100) {
  el.getBoundingClientRect = () =>
    ({ top, bottom: top + height, left, right: left + width, width, height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
}

function Rail({ handlers }: { handlers: Omit<Parameters<typeof useRailClips>[0], "railRef" | "enabled"> }) {
  const railRef = useRef<HTMLDivElement>(null);
  const clips = useRailClips({ railRef, enabled: true, ...handlers });
  return (
    <div ref={railRef} data-testid="rail" data-drop={clips.dropTarget ?? ""} {...clips.railDropProps}>
      <div {...{ [RAIL_SLIDE_ATTR]: "s1" }} />
      <DeckRailClip
        clip={clip()}
        active={false}
        unplayable={false}
        dragDy={clips.drag?.fromId === "s1" ? clips.drag.dy : null}
        onPointerDown={(e) => clips.startDrag(e, "s1")}
        onOpen={() => handlers.onOpen("s1")}
        onRemove={() => {}}
      />
      <div {...{ [RAIL_SLIDE_ATTR]: "s2" }} />
      <div {...{ [RAIL_SLIDE_ATTR]: "s3" }} />
    </div>
  );
}

function mountRail() {
  const handlers = { onFile: vi.fn(), onRefused: vi.fn(), onMove: vi.fn(), onOpen: vi.fn() };
  const out = render(<Rail handlers={handlers} />);
  const rail = out.getByTestId("rail");
  place(rail, 0, 400);
  const [s1, s2, s3] = Array.from(rail.querySelectorAll(`[${RAIL_SLIDE_ATTR}]`));
  place(s1, 0, 60);
  place(s2, 100, 60);
  place(s3, 170, 60);
  const row = rail.querySelector(".deck-rail-clip") as HTMLElement;
  place(row, 66, 24);
  return { ...out, handlers, rail, row };
}

/** A drag event at a point: jsdom's own carries no coordinates. */
function dragAt(kind: "dragOver" | "drop", el: Element, x: number, y: number, dataTransfer: object) {
  const ev = createEvent[kind](el, { dataTransfer });
  Object.defineProperty(ev, "clientX", { value: x });
  Object.defineProperty(ev, "clientY", { value: y });
  fireEvent(el, ev);
}

describe("the rail's clip drops", () => {
  afterEach(() => {
    takeFileDropZone();
  });

  it("a point belongs to the slide that starts above it, gap and clip row included", () => {
    const { rail } = mountRail();
    expect(railSlideAt(rail, 50, 10)).toBe("s1");
    expect(railSlideAt(rail, 50, 80)).toBe("s1");
    expect(railSlideAt(rail, 50, 100)).toBe("s2");
    expect(railSlideAt(rail, 50, 165)).toBe("s2");
    expect(railSlideAt(rail, 50, 390)).toBe("s3");
    expect(railSlideAt(rail, 150, 10)).toBeNull();
    expect(railSlideAt(null, 0, 0)).toBeNull();
  });

  it("a click on a clip's row opens it and moves nothing", () => {
    const { handlers, row } = mountRail();
    fireEvent.pointerDown(row, { button: 0, clientX: 50, clientY: 70 });
    fireEvent.pointerUp(row, { button: 0, clientX: 50, clientY: 70 });
    expect(handlers.onOpen).toHaveBeenCalledWith("s1");
    expect(handlers.onMove).not.toHaveBeenCalled();
  });

  it("dragging a clip's row onto another slide moves it there", () => {
    const { handlers, row, rail } = mountRail();
    fireEvent.pointerDown(row, { button: 0, clientX: 50, clientY: 70 });
    fireEvent.pointerMove(row, { buttons: 1, clientX: 50, clientY: 190 });
    expect(rail.getAttribute("data-drop")).toBe("s3");
    expect(row.classList.contains("is-dragging")).toBe(true);
    expect(row.style.transform).toBe("translateY(120px)");
    fireEvent.pointerUp(row, { button: 0, clientX: 50, clientY: 190 });
    expect(handlers.onMove).toHaveBeenCalledWith("s1", "s3");
    expect(handlers.onOpen).not.toHaveBeenCalled();
    expect(rail.getAttribute("data-drop")).toBe("");
    expect(row.classList.contains("is-dragging")).toBe(false);
  });

  it("dropping a clip back on its own slide, or outside the rail, moves nothing", () => {
    const { handlers, row, rail } = mountRail();
    fireEvent.pointerDown(row, { button: 0, clientX: 50, clientY: 70 });
    fireEvent.pointerMove(row, { buttons: 1, clientX: 50, clientY: 40 });
    expect(rail.getAttribute("data-drop")).toBe("");
    fireEvent.pointerUp(row, { button: 0 });
    fireEvent.pointerDown(row, { button: 0, clientX: 50, clientY: 70 });
    fireEvent.pointerMove(row, { buttons: 1, clientX: 300, clientY: 190 });
    fireEvent.pointerUp(row, { button: 0 });
    expect(handlers.onMove).not.toHaveBeenCalled();
    expect(handlers.onOpen).not.toHaveBeenCalled();
  });

  it("the file tree's drag lands on the slide under it, and opens no tab there", () => {
    const { handlers, rail } = mountRail();
    act(() => hoverFileDropZone({ x: 50, y: 120 }, ["/p/clips/run.mp4"]));
    expect(fileDropZoneActive()).toBe(true);
    expect(rail.getAttribute("data-drop")).toBe("s2");
    let hit: ReturnType<typeof takeFileDropZone> = null;
    act(() => {
      hit = takeFileDropZone();
    });
    expect(rail.getAttribute("data-drop")).toBe("");
    const taken = hit as ReturnType<typeof takeFileDropZone>;
    act(() => taken?.zone.drop(taken.target, taken.paths));
    expect(handlers.onFile).toHaveBeenCalledWith("s2", "/p/clips/run.mp4");
    expect(fileDropZoneActive()).toBe(false);
  });

  it("offers the rail no file that is not a clip, and leaves it when the drag does", () => {
    const { rail } = mountRail();
    act(() => hoverFileDropZone({ x: 50, y: 120 }, ["/p/notes.md"]));
    expect(fileDropZoneActive()).toBe(false);
    act(() => hoverFileDropZone({ x: 50, y: 120 }, ["/p/notes.md", "/p/a.gif"]));
    expect(rail.getAttribute("data-drop")).toBe("s2");
    act(() => hoverFileDropZone({ x: 500, y: 120 }, ["/p/a.gif"]));
    expect(fileDropZoneActive()).toBe(false);
    expect(rail.getAttribute("data-drop")).toBe("");
  });

  it("an unmounted rail is no drop zone", () => {
    const { unmount } = mountRail();
    unmount();
    hoverFileDropZone({ x: 50, y: 120 }, ["/p/a.gif"]);
    expect(fileDropZoneActive()).toBe(false);
  });

  it("a file from the system's file manager becomes the clip of the slide it is dropped on", () => {
    const { handlers, rail } = mountRail();
    const dataTransfer = {
      types: ["Files", "text/uri-list"],
      files: [],
      dropEffect: "none",
      getData: (type: string) => (type === "text/uri-list" ? "file:///p/clips/run.gif" : ""),
    };
    dragAt("dragOver", rail, 50, 20, dataTransfer);
    expect(rail.getAttribute("data-drop")).toBe("s1");
    dragAt("drop", rail, 50, 20, dataTransfer);
    expect(handlers.onFile).toHaveBeenCalledWith("s1", "/p/clips/run.gif");
    expect(rail.getAttribute("data-drop")).toBe("");
  });

  it("says so when the dropped file is no clip", () => {
    const { handlers, rail } = mountRail();
    const dataTransfer = {
      types: ["Files", "text/uri-list"],
      files: [],
      getData: (type: string) => (type === "text/uri-list" ? "file:///p/figure.png" : ""),
    };
    dragAt("drop", rail, 50, 20, dataTransfer);
    expect(handlers.onFile).not.toHaveBeenCalled();
    expect(handlers.onRefused).toHaveBeenCalledWith("/p/figure.png");
  });
});
