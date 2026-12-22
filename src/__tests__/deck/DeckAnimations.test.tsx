/**
 * Animate's "All animations" table (`DeckAnimations`): one row per slide with
 * its build steps, its transition and the clip after it.
 *
 * Decisions encoded: every slide has a row, also one with nothing that moves
 * (it can take a clip), toned and with no ▶; a click picks the slide for the
 * panel beside the table; a transition set on one of several picked rows goes
 * to all of them, set on a row outside the pick only to that row; the clip is
 * the rail's own row, with how it ends beside it.
 */

import { describe, it, expect, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { type Deck, type Interstitial, type ShapeObject, type Slide, blankSlide, emptyDeck } from "../../lib/viewers/deck/model";
import { DeckAnimations, type DeckAnimationsProps } from "../../components/embed/deck/DeckAnimations";

const clip: Interstitial = { id: "g1", src: "clips/run.gif", fit: "contain", background: "#000000", advance: { on: "manual" }, poster: 0 };

function shape(step: number): ShapeObject {
  return { id: `o${step}`, kind: "shape", shape: "rect", x: 0.1, y: 0.1, w: 0.2, h: 0.2, rot: 0, opacity: 1, fill: "#fff", stroke: "#000", strokeWidth: 1, build: { step, effect: "fade" } } as ShapeObject;
}

function slide(page: number, extra: Partial<Slide> = {}): Slide {
  return { ...blankSlide(page), ...extra };
}

/** Slide 1: two build steps and a fade. Slide 2: a clip. Slide 3: nothing. Slide 4: skipped. */
function deck(): Deck {
  return {
    ...emptyDeck("talk.pdf"),
    slides: [
      slide(1, { objects: [shape(1), shape(2)], transition: "fade" }),
      slide(2, { after: clip }),
      slide(3),
      slide(4, { skip: true }),
    ],
  };
}

function mount(d: Deck = deck(), extra: Partial<DeckAnimationsProps> = {}) {
  const props: DeckAnimationsProps = {
    deck: d,
    slideIndex: 0,
    frameOf: () => null,
    thumb: () => null,
    clipUnplayable: () => false,
    enabled: true,
    onSelectSlide: vi.fn(),
    onTransition: vi.fn(),
    onClipAdvance: vi.fn(),
    onClipRemove: vi.fn(),
    onClipFile: vi.fn(),
    onClipRefused: vi.fn(),
    onClipMove: vi.fn(),
    onPickClip: vi.fn(),
    onPlay: vi.fn(),
    ...extra,
  };
  const out = render(<DeckAnimations {...props} />);
  const rows = Array.from(out.container.querySelectorAll<HTMLElement>(".deck-anims-row"));
  return { ...out, props, rows, d };
}

const transitionOf = (row: HTMLElement) => row.querySelector(".deck-anims-trans select") as HTMLSelectElement;

describe("DeckAnimations", () => {
  it("lists every slide, also one with nothing that moves", () => {
    const { rows, container } = mount();
    expect(rows).toHaveLength(4);
    expect(rows[0].querySelector(".deck-anims-builds")?.textContent).toContain("2");
    expect(transitionOf(rows[0]).value).toBe("fade");
    expect(rows[1].querySelector(".deck-rail-clip")?.textContent).toContain("run.gif");
    expect(rows[2].classList.contains("quiet")).toBe(true);
    expect(rows[0].classList.contains("quiet")).toBe(false);
    expect(rows[3].classList.contains("skipped")).toBe(true);
    expect(container.querySelector(".deck-anims-summary")?.textContent).toContain("4");
  });

  it("marks the slide the panel shows, and a click picks another", () => {
    const { rows, props } = mount();
    expect(rows[0].classList.contains("active")).toBe(true);
    fireEvent.click(rows[2]);
    expect(props.onSelectSlide).toHaveBeenCalledWith(2);
    expect(rows[2].classList.contains("picked")).toBe(true);
  });

  it("sets a transition on its own row only", () => {
    const { rows, props, d } = mount();
    fireEvent.change(transitionOf(rows[2]), { target: { value: "wipe" } });
    expect(props.onTransition).toHaveBeenCalledWith([d.slides[2].id], "wipe");
  });

  it("sets a transition on every picked row when the row is one of them", () => {
    const { rows, props, d } = mount();
    fireEvent.click(rows[0]);
    fireEvent.click(rows[2], { ctrlKey: true });
    fireEvent.change(transitionOf(rows[2]), { target: { value: "push" } });
    expect(props.onTransition).toHaveBeenLastCalledWith([d.slides[0].id, d.slides[2].id], "push");
    // A row outside the pick changes alone.
    fireEvent.change(transitionOf(rows[1]), { target: { value: "fade" } });
    expect(props.onTransition).toHaveBeenLastCalledWith([d.slides[1].id], "fade");
  });

  it("Shift-click picks the run of slides between", () => {
    const { rows, props, d } = mount();
    fireEvent.click(rows[0]);
    fireEvent.click(rows[2], { shiftKey: true });
    expect(rows.slice(0, 3).every((r) => r.classList.contains("picked"))).toBe(true);
    expect(rows[3].classList.contains("picked")).toBe(false);
    fireEvent.change(transitionOf(rows[1]), { target: { value: "wipe" } });
    expect(props.onTransition).toHaveBeenLastCalledWith(d.slides.slice(0, 3).map((s) => s.id), "wipe");
  });

  it("Select all picks every slide, and then clears", () => {
    const { rows, container } = mount();
    const all = container.querySelector(".deck-anims-head button") as HTMLButtonElement;
    fireEvent.click(all);
    expect(rows.every((r) => r.classList.contains("picked"))).toBe(true);
    fireEvent.click(all);
    expect(rows.some((r) => r.classList.contains("picked"))).toBe(false);
  });

  it("changes how a clip ends, and removes it, without picking the row", () => {
    const { rows, props, d } = mount();
    fireEvent.change(rows[1].querySelector(".deck-anims-then") as HTMLSelectElement, { target: { value: "end-after" } });
    expect(props.onClipAdvance).toHaveBeenCalledWith(d.slides[1].id, { on: "end-after", loops: 2 });
    fireEvent.click(rows[1].querySelector(".deck-rail-clip-x") as HTMLElement);
    expect(props.onClipRemove).toHaveBeenCalledWith(d.slides[1].id);
    expect(props.onSelectSlide).not.toHaveBeenCalled();
  });

  it("offers a slide without a clip one, by the picker", () => {
    const { rows, props, d } = mount();
    expect(rows[1].querySelector(".deck-anims-add")).toBeNull();
    fireEvent.click(rows[2].querySelector(".deck-anims-add") as HTMLElement);
    expect(props.onPickClip).toHaveBeenCalledWith(d.slides[2].id);
    expect(props.onSelectSlide).not.toHaveBeenCalled();
  });

  it("plays a slide that has something to play, and no other", () => {
    const { rows, props } = mount();
    const play = (r: HTMLElement) => r.querySelector(".deck-anims-play") as HTMLButtonElement;
    expect(play(rows[2]).disabled).toBe(true);
    expect(play(rows[3]).disabled).toBe(true);
    fireEvent.click(play(rows[1]));
    expect(props.onPlay).toHaveBeenCalledWith(1);
  });

  it("shows a Beamer frame's step on its rows", () => {
    const { rows } = mount(deck(), { frameOf: (i) => (i < 2 ? { step: i + 1, steps: 2 } : null) });
    expect(rows[0].querySelector(".deck-anims-frame")?.textContent).toContain("1");
    expect(rows[2].querySelector(".deck-anims-frame")).toBeNull();
  });
});
