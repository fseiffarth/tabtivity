import { describe, expect, it, vi } from "vitest";
import { wheelZoomFactor } from "../../lib/viewers/wheelZoom";
import { attachPinchZoom } from "../../lib/viewers/usePinchZoom";

describe("wheelZoomFactor", () => {
  it("gives a mouse notch one full step, however large", () => {
    for (const notch of [80, 100, 120, 600]) {
      expect(wheelZoomFactor({ deltaY: -notch }, 1.2)).toBeCloseTo(1.2);
      expect(wheelZoomFactor({ deltaY: notch }, 1.2)).toBeCloseTo(1 / 1.2);
    }
    expect(wheelZoomFactor({ deltaY: -3, deltaMode: 1 }, 1.2)).toBeCloseTo(1.2);
  });
  it("does nothing for a sideways swipe", () => {
    expect(wheelZoomFactor({ deltaY: 0 }, 1.2)).toBe(1);
  });
  it("adds small trackpad deltas up to one notch", () => {
    const one = wheelZoomFactor({ deltaY: -8 }, 1.2);
    expect(one).toBeLessThan(1.03);
    expect(one ** 10).toBeCloseTo(1.2);
  });
  it("reads a Ctrl+wheel pinch at its own, faster rate", () => {
    expect(wheelZoomFactor({ deltaY: -4, ctrlKey: true }, 1.2)).toBeCloseTo(Math.exp(0.04), 2);
    expect(wheelZoomFactor({ deltaY: -100, ctrlKey: true }, 1.2)).toBeCloseTo(1.2);
  });
});

function gesture(type: string, scale: number) {
  return Object.assign(new Event(type, { cancelable: true, bubbles: true }), {
    scale,
    clientX: 10,
    clientY: 20,
  });
}

describe("attachPinchZoom", () => {
  it("reports each step relative to the last and blocks the page zoom", () => {
    const el = document.createElement("div");
    const onZoom = vi.fn();
    const off = attachPinchZoom(el, onZoom);
    const start = gesture("gesturestart", 1);
    el.dispatchEvent(start);
    el.dispatchEvent(gesture("gesturechange", 1.5));
    el.dispatchEvent(gesture("gesturechange", 3));
    expect(start.defaultPrevented).toBe(true);
    expect(onZoom.mock.calls.map((c) => c[0])).toEqual([1.5, 2]);
    expect(onZoom.mock.calls[0][1]).toEqual({ clientX: 10, clientY: 20 });
    el.dispatchEvent(gesture("gestureend", 3));
    off();
  });
  it("swallows Ctrl+wheel only while the gesture runs", () => {
    const el = document.createElement("div");
    document.body.append(el);
    const onWheel = vi.fn();
    el.addEventListener("wheel", onWheel);
    const off = attachPinchZoom(el, () => {});
    const tick = (ctrlKey: boolean) =>
      el.dispatchEvent(new WheelEvent("wheel", { deltaY: -5, ctrlKey, bubbles: true, cancelable: true }));
    el.dispatchEvent(gesture("gesturestart", 1));
    tick(true);
    expect(onWheel).not.toHaveBeenCalled();
    tick(false);
    el.dispatchEvent(gesture("gestureend", 1));
    tick(true);
    expect(onWheel).toHaveBeenCalledTimes(2);
    off();
    el.remove();
  });
});
