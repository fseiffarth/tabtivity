/**
 * Slide-level edits the phone makes on a `Deck`, pure. The desktop's `DeckView`
 * keeps its own inline versions of the first three (`moveSlide`, `addBlankSlide`,
 * `toggleSkip`); they are one-liners over `model.ts`'s `moveSlides`,
 * `insertSlide` and `updateSlide`, and live here only because the desktop's are
 * tied to its component state.
 */
import {
  blankSlide, duplicateSlideOf, insertSlide, moveSlides, removeSlideDurably, updateObjects, updateSlide,
  type Deck, type DeckObject, type ObjectList, type Slide,
} from "../../../../src/lib/viewers/deck/model";

/** The first non-empty line of the slide's first text box, for a tile's caption. */
export function slideLabel(slide: Slide): string {
  for (const object of slide.objects) {
    if (object.kind !== "text") continue;
    const line = object.text.split("\n").map((l) => l.trim()).find((l) => l !== "");
    if (line) return line;
  }
  return "";
}

/** `slide`'s objects replaced by `patch(objects)`. */
export function withObjects(deck: Deck, index: number, patch: (list: ObjectList) => ObjectList): Deck {
  return { ...deck, slides: updateSlide(deck.slides, index, (s) => ({ ...s, objects: patch(s.objects) })) };
}

/** One object of slide `index` replaced by `next` (same id). Locked objects stay. */
export function replaceObject(deck: Deck, index: number, next: DeckObject): Deck {
  return withObjects(deck, index, (list) => updateObjects(list, [next.id], () => next));
}

export function setNotes(deck: Deck, index: number, notes: string): Deck {
  return { ...deck, slides: updateSlide(deck.slides, index, (s) => s.notes === notes ? s : { ...s, notes }) };
}

/** The slide at `index` swapped with its neighbour in direction `dir`. */
export function moveSlideBy(deck: Deck, index: number, dir: -1 | 1): Deck {
  const to = index + dir;
  if (to < 0 || to >= deck.slides.length) return deck;
  return { ...deck, slides: moveSlides(deck.slides, [deck.slides[index].id], to) };
}

/** An empty slide after `index` on the same base page. */
export function addBlankAfter(deck: Deck, index: number): Deck {
  const anchor = deck.slides[index]?.anchor ?? { page: 1 };
  const fresh: Slide = { ...blankSlide(anchor.page), anchor: { ...anchor } };
  return { ...deck, slides: insertSlide(deck.slides, fresh, index + 1) };
}

/** A copy of the slide at `index`, right after it. */
export function duplicateSlideAt(deck: Deck, index: number): Deck {
  const source = deck.slides[index];
  if (!source) return deck;
  return { ...deck, slides: insertSlide(deck.slides, duplicateSlideOf(source), index + 1) };
}

export function toggleSkipAt(deck: Deck, index: number): Deck {
  return { ...deck, slides: updateSlide(deck.slides, index, (s) => ({ ...s, skip: s.skip ? undefined : true })) };
}

/** The slide at `index` removed by the desktop's rule (`removeSlideDurably`). */
export function deleteSlideAt(deck: Deck, index: number): Deck {
  const victim = deck.slides[index];
  return victim ? removeSlideDurably(deck, victim.id) : deck;
}
