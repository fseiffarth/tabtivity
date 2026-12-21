/**
 * The deck stage's fingers (`DeckPhoneStage`): tap selects, a drag previews and
 * is handed up once on lift, the corner handle resizes, a double tap on text
 * asks for its words, a locked or read-only object never moves.
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DeckPhoneStage } from "../../../mobile-web/src/components/deck/DeckPhoneStage";
import { blankSlide, defaultTheme, emptyDeck, textObjectAt, type Deck, type DeckObject } from "../../../src/lib/viewers/deck/model";

// 16:9 page box; the stage is 400 x 225 CSS px, so one fraction is 400 / 225 px.
const box = { left: 0, top: 0, width: 400, height: 225, right: 400, bottom: 225, x: 0, y: 0, toJSON: () => ({}) };
const obj = (over: Partial<DeckObject> = {}): DeckObject => ({ ...textObjectAt(defaultTheme(), "o1"), x: 0.2, y: 0.2, w: 0.4, h: 0.2, ...over } as DeckObject);
const deckWith = (...objects: DeckObject[]): Deck => ({ ...emptyDeck("t.pdf"), pageWidth: 400, pageHeight: 225, slides: [{ ...blankSlide(1), objects }] });

beforeEach(() => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(box as DOMRect);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function stage(objects: DeckObject[], over: { selectedId?: string | null; readOnly?: boolean } = {}) {
  const deck = deckWith(...objects);
  const calls = { select: vi.fn(), commit: vi.fn(), edit: vi.fn() };
  const view = render(<DeckPhoneStage deck={deck} slide={deck.slides[0]} plate={undefined} plateNote={null} assetUrls={{}}
    selectedId={over.selectedId ?? null} readOnly={over.readOnly ?? false}
    onSelect={calls.select} onCommit={calls.commit} onEditText={calls.edit} onPageWidth={() => {}} />);
  const page = view.container.querySelector(".deck-phone-page") as HTMLElement;
  return { ...calls, page, view };
}
const finger = (page: HTMLElement, type: "pointerDown" | "pointerMove" | "pointerUp", x: number, y: number, timeStamp = 0) =>
  fireEvent[type](page, { pointerId: 1, clientX: x, clientY: y, timeStamp });

describe("DeckPhoneStage", () => {
  it("draws the slide's objects over the page", () => {
    const { page } = stage([obj()]);
    expect(page.querySelector('[data-object-id="o1"]')).not.toBeNull();
  });

  it("selects on tap and clears the selection on an empty tap", () => {
    const { page, select } = stage([obj()]);
    finger(page, "pointerDown", 120, 60);
    finger(page, "pointerUp", 120, 60, 80);
    expect(select).toHaveBeenLastCalledWith("o1");
    finger(page, "pointerDown", 380, 215);
    finger(page, "pointerUp", 380, 215, 80);
    expect(select).toHaveBeenLastCalledWith(null);
  });

  it("moves by a drag and commits once, on lift", () => {
    const { page, commit } = stage([obj()]);
    finger(page, "pointerDown", 120, 60);
    finger(page, "pointerMove", 160, 60);
    finger(page, "pointerMove", 200, 90);
    expect(commit).not.toHaveBeenCalled();
    finger(page, "pointerUp", 200, 90, 400);
    expect(commit).toHaveBeenCalledTimes(1);
    const moved = commit.mock.calls[0][0] as DeckObject;
    expect(moved.x).toBeCloseTo(0.2 + 80 / 400);
    expect(moved.y).toBeCloseTo(0.2 + 30 / 225);
    expect(moved.w).toBe(0.4);
  });

  it("resizes from the selected object's corner handle", () => {
    const { page, commit } = stage([obj()], { selectedId: "o1" });
    // The corner sits at (0.6, 0.4) of the page.
    finger(page, "pointerDown", 240, 90);
    finger(page, "pointerMove", 280, 112);
    finger(page, "pointerUp", 280, 112, 400);
    const resized = commit.mock.calls[0][0] as DeckObject;
    expect(resized.x).toBe(0.2);
    expect(resized.w).toBeCloseTo(0.4 + 40 / 400);
    expect(resized.h).toBeGreaterThan(0.2);
  });

  it("opens a text box's words on a double tap, not on a single one", () => {
    const { page, edit } = stage([obj()]);
    finger(page, "pointerDown", 120, 60);
    finger(page, "pointerUp", 120, 60, 100);
    expect(edit).not.toHaveBeenCalled();
    finger(page, "pointerDown", 121, 61, 200);
    finger(page, "pointerUp", 121, 61, 260);
    expect(edit).toHaveBeenCalledWith("o1");
  });

  it("never moves a locked object or anything while read-only, but still selects", () => {
    for (const [objects, readOnly] of [[[obj({ locked: true })], false], [[obj()], true]] as const) {
      const { page, commit, select } = stage([...objects], { readOnly });
      finger(page, "pointerDown", 120, 60);
      finger(page, "pointerMove", 220, 100);
      finger(page, "pointerUp", 220, 100, 400);
      expect(commit).not.toHaveBeenCalled();
      expect(select).toHaveBeenCalledWith("o1");
      cleanup();
    }
  });

  it("hands nothing up for a cancelled gesture", () => {
    const { page, commit } = stage([obj()]);
    finger(page, "pointerDown", 120, 60);
    finger(page, "pointerMove", 220, 100);
    fireEvent.pointerCancel(page, { pointerId: 1, clientX: 220, clientY: 100 });
    expect(commit).not.toHaveBeenCalled();
  });
});
