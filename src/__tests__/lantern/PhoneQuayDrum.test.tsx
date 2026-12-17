/**
 * The phone's Quay deck as a drum: the card in front whole, its neighbours
 * cut to their heads above and below; a swipe, a wheel notch, ↑/↓ or a tap on
 * a neighbour rolls it round without reordering anything, a drag rolls it
 * continuously with the finger and a flick spins on, a swipe is not also a
 * tap, and Later keeps the drum where it is.
 */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityTab } from "../../../mobile-web/src/api";
import { QuayDeck, type QuayDeckProps } from "../../../mobile-web/src/components/lantern/QuayDeck";
import { quayCards } from "../../../mobile-web/src/components/lantern/quayOrder";
import { CheckIcon } from "../../../mobile-web/src/glyphs";

function tab(id: string): ActivityTab {
  return { id, label: id, kind: "agent", agent_label: "Claude", agent_status: "question", available: true, viewer_busy: false, project_id: "p1", project_label: "Alpha" };
}

const original = (Element.prototype as { animate?: unknown }).animate;

beforeEach(() => {
  (Element.prototype as unknown as { animate: () => void }).animate = () => {};
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance"] });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  (Element.prototype as { animate?: unknown }).animate = original;
  vi.restoreAllMocks();
});

function props(ids: string[], openTab: (tab: ActivityTab) => void = () => {}): QuayDeckProps {
  return {
    cards: quayCards(ids.map(tab), [], []),
    loaded: true,
    now: 0,
    calm: false,
    openTab,
    continueKey: () => null,
    continuing: null,
    onContinue: () => {},
    alertOpener: () => undefined,
    alertIcon: () => CheckIcon,
    alertTime: () => "",
    alertDoneLabel: () => "",
    finishing: null,
    onFinish: () => {},
    onLamp: () => {},
  };
}

const slot = (root: HTMLElement, side: string) => root.querySelector<HTMLElement>(`.ln-quay-slot[data-side="${side}"]`);
const front = (root: HTMLElement) => slot(root, "front")?.querySelector(".ln-quay-who strong")?.textContent;
/** The neighbours a reader sees: the slots either side that are not hidden. */
const ghosts = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('.ln-quay-slot:is([data-side="above"], [data-side="below"])')]
  .filter((el) => el.style.visibility !== "hidden")
  .map((el) => `${el.dataset.side}:${el.querySelector(".ln-quay-who strong")?.textContent}`);
const drum = (root: HTMLElement) => root.querySelector<HTMLElement>(".ln-quay-drum")!;
/** Lets the drum's spring roll to rest. */
const roll = () => act(() => { vi.advanceTimersByTime(3000); });

function swipe(root: HTMLElement, dy: number, target: Element = drum(root)) {
  fireEvent.pointerDown(target, { pointerId: 1, clientY: 200, button: 0, pointerType: "touch" });
  fireEvent.pointerUp(target, { pointerId: 1, clientY: 200 + dy, pointerType: "touch" });
  roll();
}

/** A tap as a finger makes one: down and up in place, then the click. */
function tap(target: Element) {
  fireEvent.pointerDown(target, { pointerId: 2, clientY: 100, button: 0, pointerType: "touch" });
  fireEvent.pointerUp(target, { pointerId: 2, clientY: 100, pointerType: "touch" });
  fireEvent.click(target);
  roll();
}

describe("the Quay drum", () => {
  it("draws the card in front whole with the one before above and the one after below", () => {
    const { container } = render(<QuayDeck {...props(["a", "b", "c", "d"])} />);
    expect(front(container)).toBe("a");
    expect(ghosts(container)).toEqual(["above:d", "below:b"]);
    expect(slot(container, "front")!.style.transform).toBe("");
    expect(slot(container, "front")!.firstElementChild!.hasAttribute("inert")).toBe(false);
    // A neighbour is cut down to its head and cannot be pressed through.
    expect(slot(container, "below")!.style.clipPath).toContain("inset(");
    expect(slot(container, "below")!.firstElementChild!.hasAttribute("inert")).toBe(true);
    expect(container.querySelectorAll(".ln-quay-dot")).toHaveLength(4);
  });

  it("draws two cards with only the one after, and one card alone", () => {
    const two = render(<QuayDeck {...props(["a", "b"])} />);
    expect(ghosts(two.container)).toEqual(["below:b"]);
    two.unmount();
    const one = render(<QuayDeck {...props(["a"])} />);
    expect(ghosts(one.container)).toEqual([]);
    expect(one.container.querySelector(".ln-quay-dots")).toBeNull();
  });

  it("turns round on swipes, wheel notches, arrow keys and taps on a neighbour", () => {
    const { container } = render(<QuayDeck {...props(["a", "b", "c"])} />);
    swipe(container, -60);
    expect(front(container)).toBe("b");
    swipe(container, 60);
    expect(front(container)).toBe("a");
    swipe(container, 60);
    expect(front(container)).toBe("c");
    fireEvent.keyDown(drum(container), { key: "ArrowDown" });
    roll();
    expect(front(container)).toBe("a");
    fireEvent.wheel(drum(container), { deltaY: 40, timeStamp: 10_000 });
    roll();
    expect(front(container)).toBe("b");
    tap(slot(container, "above")!);
    expect(front(container)).toBe("a");
    expect(container.querySelector(".ln-quay-dot[data-on]")).toBe(container.querySelectorAll(".ln-quay-dot")[0]);
  });

  it("rolls a notch continuously: the front hands on halfway, then settles", () => {
    const { container } = render(<QuayDeck {...props(["a", "b", "c"])} />);
    fireEvent.keyDown(drum(container), { key: "ArrowDown" });
    act(() => { vi.advanceTimersByTime(48); });
    // Under way: still "a" in front, slid partway up toward the card before's place.
    expect(front(container)).toBe("a");
    expect(slot(container, "front")!.style.transform).toMatch(/^translateY\(-/);
    roll();
    expect(front(container)).toBe("b");
    expect(slot(container, "front")!.style.transform).toBe("");
  });

  it("takes a short drag for a tap and a long one for a turn, not a press", () => {
    const openTab = vi.fn();
    const { container } = render(<QuayDeck {...props(["a", "b"], openTab)} />);
    const answer = slot(container, "front")!.querySelector<HTMLButtonElement>(".ln-quay-actions .primary")!;
    tap(answer);
    expect(openTab).toHaveBeenCalledTimes(1);
    expect(front(container)).toBe("a");
    fireEvent.pointerDown(answer, { pointerId: 1, clientY: 200, button: 0, pointerType: "touch" });
    fireEvent.pointerUp(answer, { pointerId: 1, clientY: 140, pointerType: "touch" });
    fireEvent.click(answer);
    roll();
    expect(openTab).toHaveBeenCalledTimes(1);
    expect(front(container)).toBe("b");
  });

  it("keeps the drum in place on Later: the card after comes to the front", () => {
    const { container } = render(<QuayDeck {...props(["a", "b", "c"])} />);
    swipe(container, -60);
    expect(front(container)).toBe("b");
    tap(slot(container, "front")!.querySelector(".ln-quay-later")!);
    expect(front(container)).toBe("c");
    expect(ghosts(container)).toEqual(["above:a", "below:b"]);
  });

  it("rolls with the finger, handing the front on every half card, and springs back", () => {
    const { container } = render(<QuayDeck {...props(["d1", "d2", "d3", "d4"])} />);
    const el = drum(container);
    fireEvent.pointerDown(el, { pointerId: 3, clientY: 300, button: 0, pointerType: "touch" });
    vi.advanceTimersByTime(200);
    // Past the slop the drag holds; from there the drum follows it.
    fireEvent.pointerMove(el, { pointerId: 3, clientY: 290, pointerType: "touch" });
    expect(el.dataset.dragging).toBe("");
    vi.advanceTimersByTime(200);
    fireEvent.pointerMove(el, { pointerId: 3, clientY: 260, pointerType: "touch" });
    // A quarter card up: d1 still in front, partway up, d2 rising from below.
    expect(front(container)).toBe("d1");
    const partway = slot(container, "front")!.style.transform;
    expect(partway).toMatch(/^translateY\(-/);
    vi.advanceTimersByTime(200);
    fireEvent.pointerMove(el, { pointerId: 3, clientY: 270, pointerType: "touch" });
    // Back down a little: it follows that way too, no step.
    expect(slot(container, "front")!.style.transform).not.toBe(partway);
    vi.advanceTimersByTime(200);
    fireEvent.pointerMove(el, { pointerId: 3, clientY: 210, pointerType: "touch" });
    expect(front(container)).toBe("d2");
    vi.advanceTimersByTime(200);
    fireEvent.pointerMove(el, { pointerId: 3, clientY: 100, pointerType: "touch" });
    expect(front(container)).toBe("d3");
    // Slowly, and the rest short of half a card: it stays and springs back.
    vi.advanceTimersByTime(200);
    fireEvent.pointerUp(el, { pointerId: 3, clientY: 100, pointerType: "touch" });
    expect(el.dataset.dragging).toBeUndefined();
    roll();
    expect(front(container)).toBe("d3");
    expect(slot(container, "front")!.style.transform).toBe("");
  });

  it("spins on past the release when flicked", () => {
    const { container } = render(<QuayDeck {...props(["f1", "f2", "f3", "f4", "f5"])} />);
    const el = drum(container);
    fireEvent.pointerDown(el, { pointerId: 4, clientY: 300, button: 0, pointerType: "touch" });
    fireEvent.pointerMove(el, { pointerId: 4, clientY: 290, pointerType: "touch" });
    vi.advanceTimersByTime(20);
    fireEvent.pointerMove(el, { pointerId: 4, clientY: 250, pointerType: "touch" });
    fireEvent.pointerUp(el, { pointerId: 4, clientY: 250, pointerType: "touch" });
    // 2 px/ms: one card for the release, two more for the fling, each rolled
    // through the front in turn.
    const seen: string[] = [];
    for (let frame = 0; frame < 200; frame += 1) {
      act(() => { vi.advanceTimersByTime(16); });
      const now = front(container) ?? "";
      if (seen[seen.length - 1] !== now) seen.push(now);
    }
    expect(seen).toEqual(["f1", "f2", "f3", "f4"]);
  });

  it("turns back to the front when a tab starts asking", () => {
    // Ids of its own: "Later" is kept for the page's life, across these tests.
    const view = render(<QuayDeck {...props(["x", "y", "z"])} />);
    swipe(view.container, -60);
    expect(front(view.container)).toBe("y");
    view.rerender(<QuayDeck {...props(["new", "x", "y", "z"])} />);
    expect(front(view.container)).toBe("new");
  });
});
