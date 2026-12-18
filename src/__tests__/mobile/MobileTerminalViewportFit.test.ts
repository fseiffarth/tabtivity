/**
 * The terminal screen is pinned to the visual viewport while the on-screen
 * keyboard comes and goes (`terminal/viewportFit.ts`).
 *
 * On iOS (and on Android with `interactive-widget=resizes-visual`) the keyboard
 * shrinks only the visual viewport and the browser pans it down to seat the
 * composer. A screen sized to the visual height but left at the layout top lost
 * its header off the top and its composer under the keyboard; the fit follows
 * the pan (`offsetTop`), on `scroll` as well as `resize`.
 */
import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  KEYBOARD_MIN_PX, fitStyle, fitToViewport, sameFit, type ViewportFit,
} from "../../../mobile-web/src/terminal/viewportFit";
import { useTerminalViewport } from "../../../mobile-web/src/screens/terminal/useTerminalSocket";

describe("fitToViewport", () => {
  it("fills the layout viewport while no keyboard is up", () => {
    expect(fitToViewport({ height: 844, offsetTop: 0 }, 844)).toEqual({ top: 0, height: 844, keyboard: false });
  });

  it("follows a visual viewport the browser panned to seat the composer", () => {
    // iPhone 13 portrait, keyboard up, page panned by 120px.
    expect(fitToViewport({ height: 508, offsetTop: 120 }, 844)).toEqual({ top: 120, height: 508, keyboard: true });
  });

  it("does not take a collapsing toolbar for a keyboard", () => {
    expect(fitToViewport({ height: 844 - 80, offsetTop: 0 }, 844)?.keyboard).toBe(false);
    expect(fitToViewport({ height: 844 - KEYBOARD_MIN_PX, offsetTop: 0 }, 844)?.keyboard).toBe(true);
  });

  it("counts a landscape phone's short keyboard", () => {
    expect(fitToViewport({ height: 390 - 190, offsetTop: 0 }, 390)?.keyboard).toBe(true);
  });

  it("never lifts the screen above the top for a rubber-band frame", () => {
    expect(fitToViewport({ height: 844, offsetTop: -30 }, 844)?.top).toBe(0);
  });

  it("keeps the last fit while pinch-zoomed or with nothing to read", () => {
    expect(fitToViewport({ height: 422, offsetTop: 200, scale: 2 }, 844)).toBeNull();
    expect(fitToViewport({ height: 0, offsetTop: 0 }, 844)).toBeNull();
  });
});

describe("sameFit and fitStyle", () => {
  const fit: ViewportFit = { top: 120, height: 508, keyboard: true };

  it("ignores sub-pixel drift but not a move or the keyboard", () => {
    expect(sameFit(undefined, fit)).toBe(false);
    expect(sameFit(fit, { ...fit, height: 508.3 })).toBe(true);
    expect(sameFit(fit, { ...fit, top: 0 })).toBe(false);
    expect(sameFit(fit, { ...fit, keyboard: false })).toBe(false);
  });

  it("pins top and height and hands the composer the visible height", () => {
    expect(fitStyle(undefined)).toBeUndefined();
    expect(fitStyle(fit)).toEqual({ top: 120, height: 508, "--terminal-fit-h": "508px" });
  });
});

class FakeViewport extends EventTarget {
  height = 844;
  offsetTop = 0;
  scale = 1;
}

describe("useTerminalViewport", () => {
  let viewport: FakeViewport;
  let frames: FrameRequestCallback[];
  const flush = () => act(() => { const due = frames; frames = []; due.forEach((run) => run(0)); });

  beforeEach(() => {
    viewport = new FakeViewport();
    frames = [];
    vi.stubGlobal("visualViewport", viewport);
    vi.stubGlobal("innerHeight", 844);
    vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => frames.push(run));
    vi.stubGlobal("cancelAnimationFrame", () => { frames = []; });
    vi.stubGlobal("scrollTo", vi.fn());
  });

  afterEach(() => {
    document.body.classList.remove("terminal-open");
    vi.unstubAllGlobals();
  });

  const mount = () => renderHook(() => {
    const [fit, setViewportFit] = useState<ViewportFit>();
    useTerminalViewport({ setViewportFit });
    return fit;
  });

  it("fits at once, then follows the keyboard's resize and the pan's scroll, once per frame", () => {
    const hook = mount();
    expect(hook.result.current).toEqual({ top: 0, height: 844, keyboard: false });

    viewport.height = 508;
    viewport.dispatchEvent(new Event("resize"));
    viewport.offsetTop = 120;
    viewport.dispatchEvent(new Event("scroll"));
    expect(frames).toHaveLength(1);
    flush();
    expect(hook.result.current).toEqual({ top: 120, height: 508, keyboard: true });

    viewport.height = 844;
    viewport.offsetTop = 0;
    viewport.dispatchEvent(new Event("resize"));
    flush();
    expect(hook.result.current).toEqual({ top: 0, height: 844, keyboard: false });
  });

  it("brings a page left scrolled back to the top once the keyboard is down, never while it is up", () => {
    const scrollTo = vi.fn();
    vi.stubGlobal("scrollTo", scrollTo);
    mount();
    scrollTo.mockClear();
    vi.stubGlobal("scrollY", 300);

    viewport.height = 508;
    viewport.dispatchEvent(new Event("resize"));
    flush();
    expect(scrollTo).not.toHaveBeenCalled();

    viewport.height = 844;
    viewport.dispatchEvent(new Event("resize"));
    flush();
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it("stops listening when the terminal closes", () => {
    const hook = mount();
    hook.unmount();
    viewport.height = 400;
    viewport.dispatchEvent(new Event("resize"));
    expect(frames).toHaveLength(0);
    expect(document.body.classList.contains("terminal-open")).toBe(false);
  });
});
