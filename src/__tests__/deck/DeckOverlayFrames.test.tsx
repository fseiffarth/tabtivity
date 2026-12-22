/**
 * Beamer overlay pages in a running talk: one PDF page per overlay step, shown
 * as the steps of ONE slide, and changed between without a blank page.
 *
 * The decisions encoded here: frames come from the build's `.nav` (and a stale
 * one is ignored rather than trusted); a frame's pages count as one slide for
 * the counter, the next-slide preview and ↑/↓, but each stays its own stop for
 * → and ←; a GIF between two pages splits the frame, a skipped slide does not;
 * and a page change keeps the page being left up until the new one is in.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { act, render } from "@testing-library/react";
import { navPathForPdf, parseBeamerNav } from "../../lib/viewers/deck/beamerNav";
import {
  type Deck,
  type Slide,
  blankSlide,
  emptyDeck,
  overlayLeads,
  sequence,
  stopGroup,
  talkFrame,
} from "../../lib/viewers/deck/model";
import { nextSlideOf, stepSlide } from "../../lib/viewers/deck/present";
import { type BasePage, parseDeck, reconcile, serializeDeck } from "../../lib/viewers/deck/sidecar";
import { PresentedStop } from "../../components/embed/deck/PresentedStop";
import { PresentedSlide } from "../../components/embed/deck/DeckSlideView";
import type { ShapeObject } from "../../lib/viewers/deck/model";
import type { PDFDocumentProxy } from "pdfjs-dist";

/** What `pdflatex` wrote for: frame 1 (one page), frame 2 (`\pause` + two
 *  `\only`s → pages 2–3), frame 3 (one page). */
const NAV = String.raw`\headcommand {\slideentry {0}{0}{1}{1/1}{}{0}}
\headcommand {\beamer@framepages {1}{1}}
\headcommand {\slideentry {0}{0}{2}{2/3}{}{0}}
\headcommand {\beamer@framepages {2}{3}}
\headcommand {\slideentry {0}{0}{3}{4/4}{}{0}}
\headcommand {\beamer@framepages {4}{4}}
\headcommand {\beamer@partpages {1}{4}}
\headcommand {\beamer@subsectionpages {1}{4}}
\headcommand {\beamer@sectionpages {1}{4}}
\headcommand {\beamer@documentpages {4}}
\headcommand {\gdef \inserttotalframenumber {3}}
`;

function slide(page: number, frame?: number, extra: Partial<Slide> = {}): Slide {
  const s = blankSlide(page);
  return { ...s, anchor: { ...s.anchor, ...(frame != null ? { frame } : {}) }, ...extra };
}

/** Frame 1 = slide 0; frame 2 = slides 1–3 (three overlay pages); frame 3 = slide 4. */
function deckOf(slides: Slide[]): Deck {
  return { ...emptyDeck("talk.pdf"), slides };
}

const overlayDeck = () => deckOf([slide(1, 1), slide(2, 2), slide(3, 2), slide(4, 2), slide(5, 3)]);

describe("parseBeamerNav", () => {
  it("maps every page to its frame", () => {
    expect([...(parseBeamerNav(NAV, 4) ?? new Map()).entries()]).toEqual([
      [1, 1],
      [2, 2],
      [3, 2],
      [4, 3],
    ]);
  });

  it("ignores a .nav from another build (page count differs)", () => {
    expect(parseBeamerNav(NAV, 5)).toBeNull();
  });

  it("ignores a .nav that is not Beamer's, or names pages the PDF lacks", () => {
    expect(parseBeamerNav("", 4)).toBeNull();
    expect(parseBeamerNav(String.raw`\beamer@documentpages {2}\beamer@framepages {1}{3}`, 2)).toBeNull();
  });

  it("finds the .nav beside the PDF", () => {
    expect(navPathForPdf("tex/talk.pdf")).toBe("tex/talk.nav");
    expect(navPathForPdf("tex/talk.PDF")).toBe("tex/talk.nav");
  });
});

describe("overlay runs", () => {
  it("groups consecutive pages of one frame under its first slide", () => {
    expect(overlayLeads(overlayDeck())).toEqual([0, 1, 1, 1, 4]);
  });

  it("counts frames, and the page's step within its frame", () => {
    const deck = overlayDeck();
    expect(talkFrame(deck, 0)).toEqual({ pos: 0, total: 3, step: 1, steps: 1 });
    expect(talkFrame(deck, 2)).toEqual({ pos: 1, total: 3, step: 2, steps: 3 });
    expect(talkFrame(deck, 4)).toEqual({ pos: 2, total: 3, step: 1, steps: 1 });
  });

  it("is split by a GIF between two pages, not by a skipped slide", () => {
    const gif = {
      id: "g1",
      src: "a.gif",
      fit: "contain" as const,
      background: "#000000",
      advance: { on: "manual" as const },
      poster: 0,
    };
    expect(overlayLeads(deckOf([slide(1, 2), slide(2, 2, { after: gif }), slide(3, 2)]))).toEqual([0, 0, 2]);
    expect(overlayLeads(deckOf([slide(1, 2), slide(2, 9, { skip: true }), slide(3, 2)]))).toEqual([0, 1, 0]);
  });

  it("leaves a deck without frames one slide per page", () => {
    const deck = deckOf([slide(1), slide(2), slide(3)]);
    expect(overlayLeads(deck)).toEqual([0, 1, 2]);
    // No `lead` on any stop, so decks without a .nav keep their old stops.
    expect(sequence(deck).every((s) => !("lead" in s))).toBe(true);
  });
});

describe("presenter navigation over overlay pages", () => {
  const deck = overlayDeck();
  const stops = sequence(deck);

  it("keeps every page its own stop for → and ←", () => {
    expect(stops.map((s) => s.slide)).toEqual([0, 1, 2, 3, 4]);
    expect(stops.map(stopGroup)).toEqual([0, 1, 1, 1, 4]);
  });

  it("previews the next FRAME while stepping through one", () => {
    expect(nextSlideOf(stops, 1)).toBe(4);
    expect(nextSlideOf(stops, 2)).toBe(4);
    expect(nextSlideOf(stops, 0)).toBe(1);
  });

  it("↓/↑ jump whole frames, landing on a frame's first page", () => {
    expect(stepSlide(stops, 2, 1)).toBe(4);
    expect(stepSlide(stops, 2, -1)).toBe(0);
    expect(stepSlide(stops, 4, -1)).toBe(1);
    expect(stepSlide(stops, 4, 1)).toBe(4);
  });

  it("↓ passes over a slide kept out of the talk instead of stopping", () => {
    const withSkip = sequence(deckOf([slide(1), slide(2, undefined, { skip: true }), slide(3)]));
    expect(withSkip[stepSlide(withSkip, 0, 1)].slide).toBe(2);
  });
});

describe("anchor.frame in the deck file", () => {
  const page = (n: number, frame?: number): BasePage => ({
    page: n,
    width: 364,
    height: 205,
    text: `page ${n}`,
    items: n,
    ...(frame != null ? { frame } : {}),
  });

  it("is written on load and survives a save", () => {
    const r = reconcile(deckOf([]), [page(1, 1), page(2, 2), page(3, 2)]);
    expect(r.deck.slides.map((s) => s.anchor.frame)).toEqual([1, 2, 2]);
    const back = parseDeck(serializeDeck(r.deck));
    expect(back.deck.slides.map((s) => s.anchor.frame)).toEqual([1, 2, 2]);
  });

  it("is dropped when the plate no longer has a .nav", () => {
    const first = reconcile(deckOf([]), [page(1, 1), page(2, 1)]).deck;
    const again = reconcile(first, [page(1), page(2)]).deck;
    expect(again.slides.map((s) => s.anchor.frame)).toEqual([undefined, undefined]);
  });
});

describe("PresentedStop page hand-over", () => {
  afterEach(() => vi.useRealTimers());

  function show(deck: Deck, slideIndex: number) {
    return (
      <PresentedStop
        deck={deck}
        stop={{ kind: "slide", slide: slideIndex, step: 0 }}
        doc={null}
        metrics={null}
        assets={new Map()}
        gifs={new Map()}
      />
    );
  }

  it("keeps the page being left beneath a fade until it has played", () => {
    vi.useFakeTimers();
    const deck = deckOf([slide(1, 2, { transition: "fade" }), slide(2, 2)]);
    const { container, rerender } = render(show(deck, 0));
    expect(container.querySelector(".deck-stop-out")).toBeNull();
    rerender(show(deck, 1));
    expect(container.querySelector(".deck-stop-out.is-going")).not.toBeNull();
    expect(container.querySelector(".deck-trans-fade")).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(container.querySelector(".deck-stop-out")).toBeNull();
  });

  it("cuts straight to the new page with no transition", () => {
    const deck = deckOf([slide(1, 2), slide(2, 2)]);
    const { container, rerender } = render(show(deck, 0));
    rerender(show(deck, 1));
    expect(container.querySelector(".deck-stop-out")).toBeNull();
  });

  it("plays a wipe on the page being left, above the new one", () => {
    vi.useFakeTimers();
    const deck = deckOf([slide(1, 2, { transition: "wipe" }), slide(2, 2)]);
    const { container, rerender } = render(show(deck, 0));
    rerender(show(deck, 1));
    expect(container.querySelector(".deck-stop-out.is-wipe.is-going")).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(container.querySelector(".deck-stop-out")).toBeNull();
  });
});

describe("build entrances", () => {
  it("play on a box the size of the object, so a wipe or draw is not clipped away", () => {
    // jsdom has no layout: give the host a size for the slide to fit into.
    const cw = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
    const ch = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(225);
    try {
      const arrow: ShapeObject = {
        id: "o1",
        kind: "shape",
        shape: "arrow",
        x: 0.25,
        y: 0.5,
        w: 0.5,
        h: 0,
        rot: 0,
        opacity: 1,
        stroke: "#cc0000",
        strokeWidth: 2,
        head: "arrow",
        build: { step: 1, effect: "draw" },
      };
      const s = { ...blankSlide(1), objects: [arrow] };
      const { container } = render(
        <PresentedSlide
          slide={s}
          step={1}
          doc={null}
          pageWidth={400}
          pageHeight={225}
          metrics={null}
          assets={new Map()}
          transition="none"
        />,
      );
      const wrap = container.querySelector<HTMLElement>(".deck-build-draw");
      expect(wrap).not.toBeNull();
      // A zero-height arrow still gets a box with height (the slack), around
      // the arrow's own place on the page — not the page's top edge.
      expect(parseFloat(wrap!.style.height)).toBeGreaterThan(0);
      expect(parseFloat(wrap!.style.left)).toBeGreaterThan(50);
      expect(parseFloat(wrap!.style.top)).toBeGreaterThan(80);
      expect(wrap!.classList.contains("is-tall")).toBe(false);
    } finally {
      cw.mockRestore();
      ch.mockRestore();
    }
  });
});

describe("PresentedStop while stepping fast", () => {
  let cw: { mockRestore: () => void } | null = null;
  let ch: { mockRestore: () => void } | null = null;
  afterEach(() => {
    vi.useRealTimers();
    cw?.mockRestore();
    ch?.mockRestore();
  });

  /** A plate whose pages "render" (as a failed render: jsdom has no 2D
   *  context, which the cache reports as drawn) only once released. */
  function plate() {
    const release = new Map<number, () => void>();
    const doc = {
      numPages: 9,
      getPage: (n: number) =>
        new Promise((resolve) => {
          release.set(n, () => resolve({ getViewport: () => ({ width: 364, height: 205 }) }));
        }),
    } as unknown as PDFDocumentProxy;
    return { doc, release: async (n: number) => {
      await act(async () => {
        release.get(n)?.();
        await Promise.resolve();
      });
    } };
  }

  function show(deck: Deck, i: number, doc: PDFDocumentProxy) {
    return (
      <PresentedStop
        deck={deck}
        stop={{ kind: "slide", slide: i, step: 0 }}
        doc={doc}
        metrics={null}
        assets={new Map()}
        gifs={new Map()}
      />
    );
  }

  const outgoing = (c: HTMLElement) =>
    c.querySelector(".deck-stop-out .deck-presenter-page")?.getAttribute("data-slide") ?? null;

  function sized() {
    cw = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
    ch = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(225);
  }

  it("keeps the page on screen when a page in between was never drawn", async () => {
    sized();
    const deck = deckOf([slide(1, 2), slide(2, 2), slide(3, 2)]);
    const { doc, release } = plate();
    const { container, rerender } = render(show(deck, 0, doc));
    await release(1);
    rerender(show(deck, 1, doc));
    expect(outgoing(container)).toBe(deck.slides[0].id);
    // → again before page 2 is drawn: page 1 is still what the room sees.
    rerender(show(deck, 2, doc));
    expect(outgoing(container)).toBe(deck.slides[0].id);
  });

  it("an earlier hand-over's timer does not drop the page that replaced it", async () => {
    sized();
    vi.useFakeTimers();
    const deck = deckOf([
      slide(1, 2, { transition: "fade" }),
      slide(2, 2, { transition: "fade" }),
      slide(3, 2),
    ]);
    const { doc, release } = plate();
    const { container, rerender } = render(show(deck, 0, doc));
    await release(1);
    rerender(show(deck, 1, doc));
    await release(2); // page 2 in: page 1's hand-over timer starts
    rerender(show(deck, 2, doc)); // page 3 not drawn yet
    expect(outgoing(container)).toBe(deck.slides[1].id);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(outgoing(container)).toBe(deck.slides[1].id);
  });
});
