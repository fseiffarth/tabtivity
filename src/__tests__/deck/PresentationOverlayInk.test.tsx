/**
 * `PresentationOverlay` in the deck presenter: `resetKey` (the slide) clears the
 * marker so strokes do not leak onto the next slide, and `mirrorTo` sends the
 * ink to the audience window in slide fractions. With neither prop — the pane
 * overlay over every file viewer — nothing is ever emitted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";

const { emit } = vi.hoisted(() => ({ emit: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emit,
}));

import { PresentationOverlay, type PresentationOverlayProps } from "../../components/embed/PresentationOverlay";
import { usePresentationStore } from "../../stores/viewers/presentation";
import { presentInkEvent } from "../../lib/viewers/deck/present";

const LABEL = "present-abc";

beforeEach(() => {
  emit.mockClear();
  usePresentationStore.setState({ armed: 0, presenting: 0 });
  HTMLCanvasElement.prototype.getContext = vi.fn(
    () =>
      new Proxy({}, { get: (target, key) => (key in target ? Reflect.get(target, key) : () => {}), set: () => true }),
  ) as unknown as typeof HTMLCanvasElement.prototype.getContext;
});
afterEach(cleanup);

/** The overlay in a host beside a slide box 400×225 at (100, 50). */
function Stage(props: PresentationOverlayProps) {
  return (
    <div className="presentation-host">
      <div data-ink-frame="" />
      <PresentationOverlay {...props} />
    </div>
  );
}

function setup(props: PresentationOverlayProps, withFrame = true) {
  const r = withFrame ? render(<Stage {...props} />) : render(<PresentationOverlay {...props} />);
  const frame = r.container.querySelector<HTMLElement>("[data-ink-frame]");
  if (frame) {
    frame.getBoundingClientRect = () => ({ left: 100, top: 50, width: 400, height: 225 }) as DOMRect;
  }
  const q = (sel: string) => r.container.querySelector<HTMLElement>(sel)!;
  fireEvent.click(q(".presentation-fab"));
  const marker = r.getByTitle("Marker (highlight)");
  fireEvent.click(marker);
  const undo = () => r.getByTitle("Undo last mark") as HTMLButtonElement;
  const draw = (pts: Array<[number, number]>) => {
    const cap = q(".presentation-capture");
    fireEvent.pointerDown(cap, { pointerId: 1, clientX: pts[0][0], clientY: pts[0][1] });
    for (const [x, y] of pts.slice(1)) fireEvent.pointerMove(cap, { pointerId: 1, clientX: x, clientY: y });
    fireEvent.pointerUp(cap, { pointerId: 1 });
  };
  return { ...r, marker, undo, draw };
}

const inkCalls = () => emit.mock.calls.filter((c) => (c as unknown[])[0] === presentInkEvent(LABEL));
const lastInk = () => {
  const calls = inkCalls();
  return (calls[calls.length - 1] as unknown[] | undefined)?.[1];
};
/** The last ink message of `kind`: a mount or reset sends the strokes and the view. */
const lastInkOf = (kind: string) =>
  inkCalls()
    .map((c) => (c as unknown[])[1] as { kind: string })
    .filter((m) => m.kind === kind)
    .pop();

describe("PresentationOverlay — deck mode", () => {
  it("emits nothing without props", () => {
    const { draw, undo } = setup({}, false);
    draw([[10, 10], [20, 20]]);
    expect(undo().disabled).toBe(false);
    expect(emit).not.toHaveBeenCalled();
  });

  it("emits nothing with only a resetKey", () => {
    const { draw, rerender } = setup({ resetKey: 0 });
    draw([[150, 100], [200, 120]]);
    rerender(<Stage resetKey={1} />);
    expect(emit).not.toHaveBeenCalled();
  });

  it("clears the strokes (and the undo stack) on a new resetKey, tool still armed", () => {
    const { draw, undo, marker, rerender } = setup({ resetKey: 0, mirrorTo: null });
    draw([[150, 100], [200, 120]]);
    expect(undo().disabled).toBe(false);
    rerender(<Stage resetKey={0} mirrorTo={null} />);
    expect(undo().disabled).toBe(false);
    rerender(<Stage resetKey={1} mirrorTo={null} />);
    expect(undo().disabled).toBe(true);
    expect(marker.getAttribute("aria-pressed")).toBe("true");
  });

  it("does not start a stroke when there is no slide (an interstitial)", () => {
    const { draw, undo, container } = setup({ resetKey: 0 });
    container.querySelector("[data-ink-frame]")!.remove();
    draw([[150, 100], [200, 120]]);
    expect(undo().disabled).toBe(true);
  });

  it("mirrors strokes in slide fractions and clears the audience on reset and unmount", () => {
    const { draw, rerender, unmount } = setup({ resetKey: 0, mirrorTo: LABEL });
    expect(lastInkOf("strokes")).toEqual({ kind: "strokes", strokes: [] });
    // Slide is 400 wide at x=100: (300, 162.5) is its centre.
    draw([[100, 50], [300, 162.5]]);
    expect(lastInk()).toEqual({
      kind: "strokes",
      strokes: [{ color: "#ffe14d", w: 16 / 400, a: 0.38, pts: [[0, 0], [0.5, 0.5]] }],
    });
    // The stroke was streamed before it was committed.
    const kinds = inkCalls().map((c) => ((c as unknown[])[1] as { kind: string }).kind);
    expect(kinds.indexOf("draft")).toBeGreaterThan(-1);
    expect(kinds.lastIndexOf("draft")).toBeLessThan(kinds.lastIndexOf("strokes"));

    emit.mockClear();
    rerender(<Stage resetKey={1} mirrorTo={LABEL} />);
    expect(lastInkOf("strokes")).toEqual({ kind: "strokes", strokes: [] });

    emit.mockClear();
    act(() => unmount());
    expect(lastInk()).toEqual({ kind: "off" });
  });

  it("mirrors a laser line drawn with the left button, ends it, and clears lines on reset", () => {
    const { container, rerender, getByTitle } = setup({ resetKey: 0, mirrorTo: LABEL });
    fireEvent.click(getByTitle("Laser pointer"));
    const cap = container.querySelector<HTMLElement>(".presentation-capture")!;
    emit.mockClear();
    fireEvent.pointerDown(cap, { pointerId: 1, button: 0, clientX: 100, clientY: 50 });
    fireEvent.pointerMove(cap, { pointerId: 1, clientX: 300, clientY: 162.5 });
    fireEvent.pointerUp(cap, { pointerId: 1 });
    // A frame passes: the batcher sends what it holds.
    rerender(<Stage resetKey={1} mirrorTo={LABEL} />);
    const msgs = inkCalls().map((c) => (c as unknown[])[1] as { kind: string });
    const line = msgs.filter((m) => m.kind === "laserLine");
    expect(line[line.length - 1]).toEqual({
      kind: "laserLine",
      id: 1,
      start: 0,
      pts: [[0, 0], [0.5, 0.5]],
      done: true,
    });
    expect(msgs[msgs.length - 1]).toEqual({ kind: "laserClear" });
  });

  it("tells the old audience to clear when the link closes", () => {
    const { rerender } = setup({ resetKey: 0, mirrorTo: LABEL });
    emit.mockClear();
    rerender(<Stage resetKey={0} mirrorTo={null} />);
    expect(inkCalls().map((c) => (c as unknown[])[1])).toEqual([{ kind: "off" }]);
  });
});
