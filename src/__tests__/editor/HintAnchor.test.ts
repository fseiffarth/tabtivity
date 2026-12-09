import { describe, expect, it } from "vitest";
import { BUBBLE_W, hintLayer, hintTarget, modalOpen, placeBubble } from "../../lib/shortcuts/hintAnchor";

const VW = 1200;
const VH = 800;

describe("placeBubble", () => {
  it("sits below a header control", () => {
    const spot = placeBubble({ left: 400, top: 10, bottom: 40 }, "bottom", VW, VH);
    expect(spot).toEqual({ left: 400, top: 48, above: false });
  });

  it("flips above when there is no room below", () => {
    const spot = placeBubble({ left: 400, top: 760, bottom: 790 }, "bottom", VW, VH);
    expect(spot.above).toBe(true);
    expect(spot.top).toBe(752);
  });

  it("flips below when a top-placed target is at the window's top edge", () => {
    const spot = placeBubble({ left: 400, top: 5, bottom: 30 }, "top", VW, VH);
    expect(spot.above).toBe(false);
  });

  it("clamps horizontally inside the window", () => {
    expect(placeBubble({ left: 1190, top: 10, bottom: 40 }, "bottom", VW, VH).left).toBe(VW - BUBBLE_W - 8);
    expect(placeBubble({ left: -50, top: 10, bottom: 40 }, "bottom", VW, VH).left).toBe(8);
  });

  it("tucks the bubble inside a target that fills the window", () => {
    const spot = placeBubble({ left: 0, top: 0, bottom: VH }, "bottom", VW, VH);
    expect(spot.above).toBe(false);
    expect(spot.top).toBe(8);
  });
});

describe("hintLayer", () => {
  const backdrop = (cls: string, hidden = false) => {
    const el = document.createElement("div");
    el.className = `modal-backdrop ${cls}`;
    if (hidden) el.style.display = "none";
    document.body.appendChild(el);
    return el;
  };
  const reset = () => {
    document.body.innerHTML = "";
  };

  it("is open with no dialog", () => {
    reset();
    expect(hintLayer()).toEqual({ blocked: false, within: null });
    expect(modalOpen()).toBe(false);
  });

  it("reaches inside the console window while it is the only layer", () => {
    reset();
    const consoleEl = backdrop("root-overlay-backdrop root-console-backdrop");
    expect(hintLayer()).toEqual({ blocked: false, within: consoleEl });
    expect(modalOpen()).toBe(false);
  });

  it("holds hints while a dialog is open, also over the console", () => {
    reset();
    backdrop("some-dialog");
    expect(hintLayer().blocked).toBe(true);
    backdrop("root-console-backdrop");
    expect(modalOpen()).toBe(true);
  });

  it("ignores a console kept in the DOM but hidden", () => {
    reset();
    backdrop("root-console-backdrop", true);
    expect(hintLayer()).toEqual({ blocked: false, within: null });
  });

  it("points only at targets inside the console while it is open", () => {
    reset();
    const outside = document.createElement("button");
    outside.className = "probe";
    document.body.appendChild(outside);
    const consoleEl = backdrop("root-console-backdrop");
    const inside = document.createElement("button");
    inside.className = "probe";
    consoleEl.appendChild(inside);
    const box = { width: 10, height: 10, top: 10, left: 10, bottom: 20, right: 20 } as DOMRect;
    outside.getBoundingClientRect = () => box;
    inside.getBoundingClientRect = () => box;
    expect(hintTarget(".probe")).toBe(inside);
    consoleEl.remove();
    expect(hintTarget(".probe")).toBe(outside);
  });
});
