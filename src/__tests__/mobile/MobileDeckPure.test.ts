/**
 * The phone deck editor's pure parts (`mobile-web/src/components/deck/`): the
 * finger math, the undo stack, the slide edits, and the shared `model.ts`
 * helpers the desktop `DeckView` also calls (`removeSlideDurably` — the
 * delete-rule —, `duplicateSlideOf`, `textObjectAt`, `shapeObjectAt`), plus the
 * guarantee that a deck read and re-serialized is byte-identical.
 */
import { describe, expect, it } from "vitest";

import {
  addBlankAfter, deleteSlideAt, duplicateSlideAt, moveSlideBy, replaceObject, setNotes, slideLabel, toggleSkipAt,
} from "../../../mobile-web/src/components/deck/deckOps";
import {
  canRedo, canUndo, COALESCE_MS, HISTORY_MAX, pushHistory, redoHistory, startHistory, undoHistory,
} from "../../../mobile-web/src/components/deck/deckHistory";
import {
  dragged, fitPage, hitTest, hitsHandle, isDoubleTap, isTap, resized, toFraction, MIN_SIDE_PX,
} from "../../../mobile-web/src/components/deck/deckTouch";
import {
  blankSlide, defaultTheme, duplicateSlideOf, emptyDeck, removeSlideDurably, shapeObjectAt, textObjectAt,
  type Deck, type DeckObject,
} from "../../../src/lib/viewers/deck/model";
import { parseDeck, serializeDeck } from "../../../src/lib/viewers/deck/sidecar";

const PAGE = { w: 400, h: 225 };

function text(id: string, over: Partial<DeckObject> = {}): DeckObject {
  return { ...textObjectAt(defaultTheme(), id), ...over } as DeckObject;
}

function deckOf(...slides: ReturnType<typeof blankSlide>[]): Deck {
  return { ...emptyDeck("talk.pdf"), slides };
}

describe("deckTouch", () => {
  it("fits a page into the room, by the tighter side", () => {
    expect(fitPage(16 / 9, 320, 1000)).toEqual({ w: 320, h: 180 });
    const tall = fitPage(16 / 9, 1000, 90);
    expect(tall.h).toBe(90);
    expect(tall.w).toBeCloseTo(160);
    expect(fitPage(2, 0, 100).h).toBe(0);
  });

  it("turns a client position into page fractions", () => {
    expect(toFraction(150, 60, { left: 50, top: 10, width: 200, height: 100 })).toEqual({ x: 0.5, y: 0.5 });
  });

  it("hits the topmost visible object, a hidden one never", () => {
    const below = text("a", { x: 0.1, y: 0.1, w: 0.5, h: 0.3 });
    const above = text("b", { x: 0.2, y: 0.2, w: 0.5, h: 0.3 });
    const p = { x: 0.3, y: 0.3 };
    expect(hitTest([below, above], p, PAGE)?.id).toBe("b");
    expect(hitTest([below, { ...above, hidden: true }], p, PAGE)?.id).toBe("a");
    expect(hitTest([below, above], { x: 0.95, y: 0.95 }, PAGE)).toBeNull();
  });

  it("gives a tiny object a finger-sized target and honours its rotation", () => {
    const dot = text("dot", { x: 0.5, y: 0.5, w: 0.005, h: 0.005 });
    expect(hitTest([dot], { x: 0.5 + 10 / PAGE.w, y: 0.5 + 10 / PAGE.h }, PAGE)?.id).toBe("dot");
    // A long thin box turned 90 degrees: its length now runs down the page.
    const bar = text("bar", { x: 0.2, y: 0.45, w: 0.6, h: 0.02, rot: 90 });
    const centre = { x: 0.5, y: 0.46 };
    expect(hitTest([bar], { x: centre.x, y: centre.y + 0.25 }, PAGE)?.id).toBe("bar");
    expect(hitTest([bar], { x: centre.x + 0.25, y: centre.y }, PAGE)).toBeNull();
  });

  it("drags by a fractional delta but keeps some of the object on the page", () => {
    const o = text("a", { x: 0.3, y: 0.3, w: 0.4, h: 0.2 });
    const moved = dragged(o, 0.1, -0.05);
    expect(moved.x).toBeCloseTo(0.4);
    expect(moved.y).toBeCloseTo(0.25);
    const far = dragged(o, 5, 5);
    expect(far.x).toBeLessThan(1);
    expect(far.x + far.w).toBeGreaterThan(1);
    const gone = dragged(o, -5, -5);
    expect(gone.x + gone.w).toBeGreaterThan(0);
  });

  it("resizes from the bottom-right corner, with a floor and the page's edge as the ceiling", () => {
    const o = text("a", { x: 0.2, y: 0.2, w: 0.3, h: 0.2 });
    const bigger = resized(o, 0.1, 0.1, PAGE);
    expect(bigger.w).toBeCloseTo(0.4);
    expect(bigger.h).toBeCloseTo(0.3);
    expect(bigger.x).toBe(0.2);
    const tiny = resized(o, -5, -5, PAGE);
    expect(tiny.w * PAGE.w).toBeCloseTo(MIN_SIDE_PX);
    expect(tiny.h * PAGE.h).toBeCloseTo(MIN_SIDE_PX);
    expect(resized(o, 5, 5, PAGE).w).toBeCloseTo(0.8);
  });

  it("offers the handle only on an unrotated, unlocked object, at its corner", () => {
    const o = text("a", { x: 0.2, y: 0.2, w: 0.3, h: 0.2 });
    const corner = { x: 0.5, y: 0.4 };
    expect(hitsHandle(o, corner, PAGE)).toBe(true);
    expect(hitsHandle(o, { x: 0.2, y: 0.2 }, PAGE)).toBe(false);
    expect(hitsHandle({ ...o, rot: 15 }, corner, PAGE)).toBe(false);
    expect(hitsHandle({ ...o, locked: true }, corner, PAGE)).toBe(false);
  });

  it("tells a tap from a drag and a double tap from two taps", () => {
    expect(isTap(3, 120)).toBe(true);
    expect(isTap(20, 120)).toBe(false);
    expect(isTap(3, 900)).toBe(false);
    expect(isDoubleTap({ at: 100, x: 10, y: 10 }, { at: 300, x: 14, y: 12 })).toBe(true);
    expect(isDoubleTap({ at: 100, x: 10, y: 10 }, { at: 900, x: 14, y: 12 })).toBe(false);
    expect(isDoubleTap({ at: 100, x: 10, y: 10 }, { at: 300, x: 200, y: 12 })).toBe(false);
    expect(isDoubleTap(null, { at: 300, x: 1, y: 1 })).toBe(false);
  });
});

describe("deckHistory", () => {
  it("steps back and forth, and a new edit forgets what was redone", () => {
    let h = startHistory(1);
    h = pushHistory(h, 2);
    h = pushHistory(h, 3);
    expect(h.present).toBe(3);
    h = undoHistory(h);
    expect(h.present).toBe(2);
    expect(canRedo(h)).toBe(true);
    h = redoHistory(h);
    expect(h.present).toBe(3);
    h = undoHistory(undoHistory(h));
    expect(h.present).toBe(1);
    expect(canUndo(h)).toBe(false);
    h = pushHistory(h, 9);
    expect(canRedo(h)).toBe(false);
    expect(undoHistory(startHistory(0)).present).toBe(0);
  });

  it("does not count an unchanged value as an edit", () => {
    const h = startHistory({ a: 1 });
    expect(pushHistory(h, h.present)).toBe(h);
  });

  it("folds a burst of same-key edits into one step, and a pause or another key into two", () => {
    let h = startHistory("");
    h = pushHistory(h, "a", "text", 1_000);
    h = pushHistory(h, "ab", "text", 1_200);
    h = pushHistory(h, "abc", "text", 1_000 + COALESCE_MS - 1);
    expect(h.past).toEqual([""]);
    h = pushHistory(h, "abcd", "text", 10_000);
    expect(h.past).toEqual(["", "abc"]);
    h = pushHistory(h, "abcde", "notes", 10_100);
    expect(h.past).toEqual(["", "abc", "abcd"]);
    // Keyless edits never coalesce.
    h = pushHistory(h, "1");
    h = pushHistory(h, "2");
    expect(h.past.length).toBe(5);
  });

  it("keeps at most HISTORY_MAX steps", () => {
    let h = startHistory(0);
    for (let i = 1; i <= HISTORY_MAX + 20; i += 1) h = pushHistory(h, i);
    expect(h.past.length).toBe(HISTORY_MAX);
    expect(h.past[0]).toBe(20);
  });
});

describe("the delete rule (removeSlideDurably, shared with the desktop's deleteSlide)", () => {
  it("keeps a slide's layers in `detached` and its page's print on `skippedPrints`", () => {
    const keep = blankSlide(1);
    const victim = { ...blankSlide(2), anchor: { page: 2, print: "fp-2" }, objects: [text("o1")], notes: "say hi" };
    const deck = deckOf(keep, victim);
    const after = removeSlideDurably(deck, victim.id);
    expect(after.slides.map((s) => s.id)).toEqual([keep.id]);
    expect(after.detached).toEqual([{ from: victim.anchor, objects: victim.objects, notes: "say hi" }]);
    expect(after.skippedPrints).toEqual(["fp-2"]);
  });

  it("drops an empty slide without detaching, still skips its print, and ignores an unknown id", () => {
    const empty = { ...blankSlide(1), anchor: { page: 1, print: "fp-1" } };
    const deck = deckOf(empty, blankSlide(2));
    const after = removeSlideDurably(deck, empty.id);
    expect(after.detached).toEqual([]);
    expect(after.skippedPrints).toEqual(["fp-1"]);
    expect(removeSlideDurably(deck, "nope")).toBe(deck);
    const noPrint = removeSlideDurably(deckOf(blankSlide(1), blankSlide(2)), deck.slides[1].id);
    expect(noPrint.skippedPrints).toBeUndefined();
  });

  it("deleteSlideAt goes by position through the same rule", () => {
    const victim = { ...blankSlide(1), objects: [text("o1")] };
    const after = deleteSlideAt(deckOf(victim, blankSlide(2)), 0);
    expect(after.slides).toHaveLength(1);
    expect(after.detached).toHaveLength(1);
  });
});

describe("slide and object helpers", () => {
  it("duplicates a slide with fresh ids on the same page, right after it", () => {
    const src = { ...blankSlide(3), objects: [text("o1"), text("o2")], notes: "n" };
    const copy = duplicateSlideOf(src);
    expect(copy.id).not.toBe(src.id);
    expect(copy.anchor).toEqual(src.anchor);
    expect(copy.notes).toBe("n");
    expect(copy.objects.map((o) => o.id)).not.toContain("o1");
    expect(copy.objects.map((o) => o.kind)).toEqual(["text", "text"]);
    const deck = duplicateSlideAt(deckOf(src, blankSlide(4)), 0);
    expect(deck.slides.map((s) => s.anchor.page)).toEqual([3, 3, 4]);
  });

  it("builds new text and shape objects from the theme", () => {
    const theme = { ...defaultTheme(), shapeFill: "#123456" };
    const t = textObjectAt(theme, "t1");
    expect(t).toMatchObject({ id: "t1", kind: "text", text: "Text", rot: 0, opacity: 1 });
    expect(t.style).toEqual(theme.text);
    expect(t.style).not.toBe(theme.text);
    expect(shapeObjectAt(theme, "s1")).toMatchObject({ id: "s1", kind: "shape", shape: "rect", fill: "#123456" });
  });

  it("moves, adds, skips and edits notes", () => {
    const a = blankSlide(1), b = blankSlide(2), c = blankSlide(3);
    const deck = deckOf(a, b, c);
    expect(moveSlideBy(deck, 0, 1).slides.map((s) => s.id)).toEqual([b.id, a.id, c.id]);
    expect(moveSlideBy(deck, 0, -1)).toBe(deck);
    expect(moveSlideBy(deck, 2, 1)).toBe(deck);
    const added = addBlankAfter(deck, 1);
    expect(added.slides).toHaveLength(4);
    expect(added.slides[2].anchor).toEqual({ page: 2 });
    expect(toggleSkipAt(deck, 0).slides[0].skip).toBe(true);
    expect(toggleSkipAt(toggleSkipAt(deck, 0), 0).slides[0].skip).toBeUndefined();
    expect(setNotes(deck, 1, "hello").slides[1].notes).toBe("hello");
    expect(setNotes(deck, 1, "")).toEqual(deck);
  });

  it("replaces one object by id and never a locked one, and labels a tile by its first words", () => {
    const o = text("o1", { text: "\n  Title line\nsecond" } as Partial<DeckObject>);
    const deck = deckOf({ ...blankSlide(1), objects: [o] });
    expect(slideLabel(deck.slides[0])).toBe("Title line");
    expect(slideLabel(blankSlide(1))).toBe("");
    const moved = replaceObject(deck, 0, { ...o, x: 0.9 });
    expect(moved.slides[0].objects[0].x).toBe(0.9);
    const locked = deckOf({ ...blankSlide(1), objects: [{ ...o, locked: true }] });
    expect(replaceObject(locked, 0, { ...o, x: 0.9 }).slides[0].objects[0].x).toBe(o.x);
  });
});

describe("a deck the desktop wrote", () => {
  it("reads and re-serializes byte for byte", () => {
    const deck = deckOf({ ...blankSlide(1), objects: [text("o1", { text: "Héllo \"x\"" } as Partial<DeckObject>), shapeObjectAt(defaultTheme(), "s1")], notes: "n\nm" }, blankSlide(2));
    // What the desktop writes is `serializeDeck` of a parsed deck.
    const written = serializeDeck(parseDeck(serializeDeck(deck), null).deck);
    const read = parseDeck(written, null);
    expect(read.error).toBeUndefined();
    expect(read.lossy).toBe(false);
    expect(serializeDeck(read.deck)).toBe(written);
  });

  it("flags what it would lose: a newer version is lossy", () => {
    const written = serializeDeck(deckOf(blankSlide(1)));
    const newer = JSON.stringify({ ...JSON.parse(written) as object, version: 99 });
    const read = parseDeck(newer, null);
    expect(read.lossy).toBe(true);
    expect(read.lossReason).toBeTruthy();
  });
});
