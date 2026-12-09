/**
 * The phone's Quay deck as a drum: the card in front whole, its neighbours
 * tilted above and below; a swipe, a wheel notch, ↑/↓ or a tap on a
 * neighbour turns it round without reordering anything, a drag follows the
 * finger and a flick spins on, a swipe is not also a tap, and Later keeps the
 * drum where it is.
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

const front = (root: HTMLElement) => root.querySelector(".ln-quay-card .ln-quay-who strong")?.textContent;
const ghosts = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>(".ln-quay-ghost")].map((ghost) => `${ghost.dataset.side}:${ghost.querySelector("strong")?.textContent}`);
const drum = (root: HTMLElement) => root.querySelector<HTMLElement>(".ln-quay-drum")!;

function swipe(root: HTMLElement, dy: number, target: Element = drum(root)) {
  fireEvent.pointerDown(target, { pointerId: 1, clientY: 200, button: 0, pointerType: "touch" });
  fireEvent.pointerUp(target, { pointerId: 1, clientY: 200 + dy, pointerType: "touch" });
}

/** A tap as a finger makes one: down and up in place, then the click. */
function tap(target: Element) {
  fireEvent.pointerDown(target, { pointerId: 2, clientY: 100, button: 0, pointerType: "touch" });
  fireEvent.pointerUp(target, { pointerId: 2, clientY: 100, pointerType: "touch" });
  fireEvent.click(target);
}

describe("the Quay drum", () => {
  it("draws the card in front whole with the one before above and the one after below", () => {
    const { container } = render(<QuayDeck {...props(["a", "b", "c", "d"])} />);
    expect(container.querySelectorAll(".ln-quay-card")).toHaveLength(1);
    expect(front(container)).toBe("a");
    expect(ghosts(container)).toEqual(["above:d", "below:b"]);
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
    expect(front(container)).toBe("a");
    fireEvent.wheel(drum(container), { deltaY: 40, timeStamp: 10_000 });
    expect(front(container)).toBe("b");
    tap(container.querySelector('.ln-quay-ghost[data-side="above"]')!);
    expect(front(container)).toBe("a");
    expect(container.querySelector(".ln-quay-dot[data-on]")).toBe(container.querySelectorAll(".ln-quay-dot")[0]);
  });

  it("takes a short drag for a tap and a long one for a turn, not a press", () => {
    const openTab = vi.fn();
    const { container } = render(<QuayDeck {...props(["a", "b"], openTab)} />);
    const answer = container.querySelector<HTMLButtonElement>(".ln-quay-actions .primary")!;
    tap(answer);
    expect(openTab).toHaveBeenCalledTimes(1);
    expect(front(container)).toBe("a");
    swipe(container, -60, answer);
    fireEvent.click(answer);
    expect(openTab).toHaveBeenCalledTimes(1);
    expect(front(container)).toBe("b");
  });

  it("keeps the drum in place on Later: the card after comes to the front", () => {
    const { container } = render(<QuayDeck {...props(["a", "b", "c"])} />);
    swipe(container, -60);
    expect(front(container)).toBe("b");
    tap(container.querySelector(".ln-quay-later")!);
    expect(front(container)).toBe("c");
    expect(ghosts(container)).toEqual(["above:a", "below:b"]);
  });

  it("follows the finger, turning a card each step of a long drag, and springs back", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const { container } = render(<QuayDeck {...props(["d1", "d2", "d3", "d4"])} />);
    const el = drum(container);
    fireEvent.pointerDown(el, { pointerId: 3, clientY: 300, button: 0, pointerType: "touch" });
    vi.advanceTimersByTime(200);
    fireEvent.pointerMove(el, { pointerId: 3, clientY: 280, pointerType: "touch" });
    expect(el.dataset.dragging).toBe("");
    expect(Number(el.style.getPropertyValue("--ln-drum-pull"))).toBeLessThan(0);
    expect(front(container)).toBe("d1");
    vi.advanceTimersByTime(200);
    fireEvent.pointerMove(el, { pointerId: 3, clientY: 230, pointerType: "touch" });
    expect(front(container)).toBe("d2");
    vi.advanceTimersByTime(200);
    fireEvent.pointerMove(el, { pointerId: 3, clientY: 165, pointerType: "touch" });
    expect(front(container)).toBe("d3");
    // Slowly, and the rest short of a turn: it stays and springs back.
    fireEvent.pointerUp(el, { pointerId: 3, clientY: 165, pointerType: "touch" });
    expect(front(container)).toBe("d3");
    expect(el.dataset.dragging).toBeUndefined();
    expect(el.style.getPropertyValue("--ln-drum-pull")).toBe("");
  });

  it("spins on past the release when flicked", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const { container } = render(<QuayDeck {...props(["f1", "f2", "f3", "f4", "f5"])} />);
    const el = drum(container);
    fireEvent.pointerDown(el, { pointerId: 4, clientY: 300, button: 0, pointerType: "touch" });
    fireEvent.pointerMove(el, { pointerId: 4, clientY: 290, pointerType: "touch" });
    vi.advanceTimersByTime(20);
    fireEvent.pointerMove(el, { pointerId: 4, clientY: 250, pointerType: "touch" });
    fireEvent.pointerUp(el, { pointerId: 4, clientY: 250, pointerType: "touch" });
    // 2 px/ms: the release turns one, the fling two more.
    expect(front(container)).toBe("f2");
    act(() => { vi.advanceTimersByTime(1000); });
    expect(front(container)).toBe("f4");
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
