/**
 * Tab strip overflow (tab bar redesign 2026-12-20): each chevron counts the
 * tabs wholly hidden on its side and turns amber while one of them waits on a
 * decision; the strip measure marks labels its width cap cuts. Covers the pure
 * count, the DOM reading of a stubbed strip, and the chevron's markup.
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StripChevron } from "../../components/tabs/StripChevron";
import { hiddenPastEdges, readStripOverflow } from "../../lib/tabs/stripOverflow";

afterEach(cleanup);

describe("hiddenPastEdges", () => {
  it("counts only tabs wholly past an edge, and says whether one of them waits", () => {
    const items = [
      { left: -300, right: -200, waiting: true },
      { left: -200, right: -100, waiting: false },
      // Partly in view, under the fade: on screen, not counted.
      { left: -50, right: 50, waiting: true },
      { left: 60, right: 380, waiting: false },
      { left: 390, right: 450, waiting: false },
      { left: 400, right: 500, waiting: false },
      { left: 500, right: 600, waiting: false },
    ];
    expect(hiddenPastEdges(0, 400, items)).toEqual({ left: 2, right: 2, leftWaiting: true, rightWaiting: false });
  });

  it("absorbs a sub-pixel touch at the edge", () => {
    expect(hiddenPastEdges(0, 400, [{ left: -100, right: 0.5, waiting: false }]).left).toBe(1);
    expect(hiddenPastEdges(0, 400, [{ left: 399.5, right: 500, waiting: true }])).toMatchObject({ right: 1, rightWaiting: true });
  });
});

function stubStrip(boxes: { left: number; width: number; waiting?: boolean; clipped?: boolean }[]) {
  const strip = document.createElement("div");
  Object.defineProperties(strip, {
    scrollLeft: { value: 200, configurable: true },
    clientWidth: { value: 400, configurable: true },
    scrollWidth: { value: 1200, configurable: true },
  });
  strip.getBoundingClientRect = () => ({ left: 0, right: 400, top: 0, bottom: 30, width: 400, height: 30, x: 0, y: 0, toJSON: () => ({}) });
  for (const b of boxes) {
    const tab = document.createElement("div");
    tab.className = b.waiting ? "tab needs-decision" : "tab";
    const label = document.createElement("span");
    label.className = "tab-label";
    Object.defineProperties(label, {
      scrollWidth: { value: b.clipped ? 220 : 100, configurable: true },
      clientWidth: { value: b.clipped ? 150 : 100, configurable: true },
    });
    tab.appendChild(label);
    tab.getBoundingClientRect = () => ({
      left: b.left, right: b.left + b.width, top: 0, bottom: 30, width: b.width, height: 30, x: b.left, y: 0, toJSON: () => ({}),
    });
    strip.appendChild(tab);
  }
  // A drop placeholder or slack element is not a tab and is never counted.
  strip.appendChild(document.createElement("span"));
  return strip;
}

describe("readStripOverflow", () => {
  it("reads both edges off the tabs and marks a label its cap cuts", () => {
    const strip = stubStrip([
      { left: -260, width: 120, waiting: true },
      { left: -130, width: 120, clipped: true },
      { left: 0, width: 200 },
      { left: 210, width: 180 },
      { left: 410, width: 120 },
    ]);
    expect(readStripOverflow(strip)).toEqual({
      canLeft: true, canRight: true, left: 2, right: 1, leftWaiting: true, rightWaiting: false,
    });
    const labels = strip.querySelectorAll(".tab-label");
    expect(labels[1].hasAttribute("data-clipped")).toBe(true);
    expect(labels[2].hasAttribute("data-clipped")).toBe(false);
  });
});

describe("StripChevron", () => {
  it("scrolls while a drag rests on it and replays the move as the strip scrolls", () => {
    const onHoverStart = vi.fn();
    const onHoverEnd = vi.fn();
    const bar = (dragging: boolean) => (
      <div>
        <div className="tab-strip" />
        <StripChevron dir="right" count={1} waiting={false} scrollTitle="Scroll tabs right" dragging={dragging} onScroll={() => {}} onHoverStart={onHoverStart} onHoverEnd={onHoverEnd} />
      </div>
    );
    const { container, rerender } = render(bar(false));
    const btn = container.querySelector("button")!;
    btn.getBoundingClientRect = () => ({ left: 200, right: 224, top: 0, bottom: 24 }) as DOMRect;
    const move = (clientX: number) => fireEvent(window, new MouseEvent("pointermove", { clientX, clientY: 10 }));

    move(210);
    expect(onHoverStart).not.toHaveBeenCalled();

    rerender(bar(true));
    move(210);
    move(212);
    expect(onHoverStart).toHaveBeenCalledTimes(1);

    const seen: number[] = [];
    const record = (e: Event) => seen.push((e as MouseEvent).clientX);
    window.addEventListener("pointermove", record);
    fireEvent.scroll(container.querySelector(".tab-strip")!);
    window.removeEventListener("pointermove", record);
    expect(seen).toEqual([212]);

    move(100);
    expect(onHoverEnd).toHaveBeenCalledTimes(1);
    move(210);
    rerender(bar(false));
    expect(onHoverEnd).toHaveBeenCalledTimes(2);
  });

  it("shows the count, names it and turns amber for a waiting tab", () => {
    const onScroll = vi.fn();
    const { container } = render(
      <StripChevron dir="left" count={3} waiting scrollTitle="Scroll tabs left" onScroll={onScroll} onHoverStart={() => {}} onHoverEnd={() => {}} />,
    );
    const btn = container.querySelector("button")!;
    expect(btn.className).toBe("tab-scroll-btn left counted waiting");
    expect(btn.querySelector(".tab-scroll-count")?.textContent).toBe("3");
    expect(btn.title).toBe("Scroll tabs left · 3 more tabs on the left · A tab out of view is waiting for you");
    fireEvent.click(btn);
    expect(onScroll).toHaveBeenCalledTimes(1);
  });

  it("is a plain chevron with nothing hidden wholly on its side", () => {
    const { container } = render(
      <StripChevron dir="right" count={0} waiting={false} scrollTitle="Scroll tabs right" onScroll={() => {}} onHoverStart={() => {}} onHoverEnd={() => {}} />,
    );
    const btn = container.querySelector("button")!;
    expect(btn.className).toBe("tab-scroll-btn right");
    expect(btn.querySelector(".tab-scroll-count")).toBeNull();
    expect(btn.title).toBe("Scroll tabs right");
  });
});
