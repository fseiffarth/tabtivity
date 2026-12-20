import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";
import { useRef } from "react";
import { useNearView } from "../../components/embed/deck/useNearView";

type Callback = (entries: { isIntersecting: boolean }[]) => void;

function Probe() {
  const ref = useRef<HTMLSpanElement | null>(null);
  const near = useNearView(ref, ".deck-rail");
  return <span ref={ref} data-near={String(near)} />;
}

function Rail() {
  return (
    <div className="deck-rail">
      <Probe />
    </div>
  );
}

describe("useNearView (lazy deck thumbnails)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("stays off until the row nears its scroller, then stays on", () => {
    const observers: { cb: Callback; root: Element | null; disconnect: () => void }[] = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        disconnect = vi.fn();
        constructor(cb: Callback, opts: { root: Element | null }) {
          observers.push({ cb, root: opts.root, disconnect: this.disconnect });
        }
        observe() {}
      },
    );
    const { container } = render(<Rail />);
    const probe = container.querySelector("[data-near]");
    expect(probe?.getAttribute("data-near")).toBe("false");
    // Rooted at the rail, so the margin widens the scroller, not the window.
    expect(observers[0].root).toBe(container.querySelector(".deck-rail"));

    act(() => observers[0].cb([{ isIntersecting: false }]));
    expect(probe?.getAttribute("data-near")).toBe("false");
    act(() => observers[0].cb([{ isIntersecting: true }]));
    expect(probe?.getAttribute("data-near")).toBe("true");
    // Sticky: the observer is let go and no new one is made.
    expect(observers[0].disconnect).toHaveBeenCalled();
    expect(observers).toHaveLength(1);
  });

  it("renders at once where there is no observer", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const { container } = render(<Rail />);
    expect(container.querySelector("[data-near]")?.getAttribute("data-near")).toBe("true");
  });
});
