import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installTerminalTouchScroll } from "../../../mobile-web/src/terminal/touchScroll";
import { BRAND } from "../../lib/brand";

/** A pointer event with the fields jsdom's Event does not carry. */
function pointer(host: HTMLElement, type: string, pointerId: number, clientX: number, clientY: number) {
  const event = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.assign(event, { pointerId, pointerType: "touch", clientX, clientY });
  host.dispatchEvent(event);
  return event;
}

describe(`${BRAND.display} Mobile terminal touch scrolling`, () => {
  afterEach(() => vi.unstubAllGlobals());

  it("scrolls xterm history from a captured phone pointer drag", () => {
    vi.stubGlobal("PointerEvent", class PointerEvent {});
    const host = document.createElement("div");
    const scrollLines = vi.fn();
    const remove = installTerminalTouchScroll(host, { scrollLines });

    // jsdom's Event does not carry PointerEvent coordinates, so send the
    // browser fields the handler receives on a real phone.
    const down = new Event("pointerdown", { bubbles: true }) as PointerEvent;
    Object.assign(down, { pointerId: 7, pointerType: "touch", clientY: 200 });
    host.dispatchEvent(down);
    const move = new Event("pointermove", { bubbles: true, cancelable: true }) as PointerEvent;
    Object.assign(move, { pointerId: 7, pointerType: "touch", clientY: 144 });
    host.dispatchEvent(move);

    expect(scrollLines).toHaveBeenCalledWith(4);
    expect(move.defaultPrevented).toBe(true);

    const up = new Event("pointerup", { bubbles: true }) as PointerEvent;
    Object.assign(up, { pointerId: 7, pointerType: "touch", clientY: 144 });
    host.dispatchEvent(up);
    const afterUp = new Event("pointermove", { bubbles: true, cancelable: true }) as PointerEvent;
    Object.assign(afterUp, { pointerId: 7, pointerType: "touch", clientY: 88 });
    host.dispatchEvent(afterUp);
    expect(scrollLines).toHaveBeenCalledTimes(1);

    remove();
  });

  it("pans the rows hidden below the fold before it scrolls history", () => {
    vi.stubGlobal("PointerEvent", class PointerEvent {});
    // The emulator carries the desktop window's row count, so its screen is
    // taller than the phone's box: 300px of it are out of sight.
    const host = document.createElement("div");
    Object.defineProperty(host, "clientHeight", { get: () => 340 });
    Object.defineProperty(host, "scrollHeight", { get: () => 640 });
    host.scrollTop = 300;
    const scrollLines = vi.fn();
    installTerminalTouchScroll(host, { scrollLines });

    const down = new Event("pointerdown", { bubbles: true }) as PointerEvent;
    Object.assign(down, { pointerId: 9, pointerType: "touch", clientX: 100, clientY: 100 });
    host.dispatchEvent(down);

    // Dragging down asks for older output: the box walks back over the hidden
    // rows first, and the buffer stays where it is.
    const up = new Event("pointermove", { bubbles: true, cancelable: true }) as PointerEvent;
    Object.assign(up, { pointerId: 9, pointerType: "touch", clientX: 100, clientY: 380 });
    host.dispatchEvent(up);
    expect(host.scrollTop).toBe(20);
    expect(scrollLines).not.toHaveBeenCalled();

    // Past the top of the screen the same drag continues into the scrollback.
    const further = new Event("pointermove", { bubbles: true, cancelable: true }) as PointerEvent;
    Object.assign(further, { pointerId: 9, pointerType: "touch", clientX: 100, clientY: 464 });
    host.dispatchEvent(further);
    expect(host.scrollTop).toBe(0);
    expect(scrollLines).toHaveBeenCalledWith(-4);
  });

  it("pans the wide session sideways instead of scrolling history", () => {
    vi.stubGlobal("PointerEvent", class PointerEvent {});
    // tmux sized the window to a desktop client: 600px of the screen sit off
    // the phone's right edge.
    const host = document.createElement("div");
    Object.defineProperty(host, "clientWidth", { get: () => 380 });
    Object.defineProperty(host, "scrollWidth", { get: () => 980 });
    const scrollLines = vi.fn();
    installTerminalTouchScroll(host, { scrollLines });

    const down = new Event("pointerdown", { bubbles: true }) as PointerEvent;
    Object.assign(down, { pointerId: 3, pointerType: "touch", clientX: 300, clientY: 200 });
    host.dispatchEvent(down);
    const move = new Event("pointermove", { bubbles: true, cancelable: true }) as PointerEvent;
    Object.assign(move, { pointerId: 3, pointerType: "touch", clientX: 210, clientY: 186 });
    host.dispatchEvent(move);

    // The whole drag from the touch-down lands on the box, so the text stays
    // under the finger — and the buffer does not move with it.
    expect(host.scrollLeft).toBe(90);
    expect(scrollLines).not.toHaveBeenCalled();

    // The rest of that drag stays sideways, even where it turns vertical.
    const further = new Event("pointermove", { bubbles: true, cancelable: true }) as PointerEvent;
    Object.assign(further, { pointerId: 3, pointerType: "touch", clientX: 208, clientY: 60 });
    host.dispatchEvent(further);
    expect(host.scrollLeft).toBe(92);
    expect(scrollLines).not.toHaveBeenCalled();

    // Dragging back stops at the first column rather than running negative.
    const back = new Event("pointermove", { bubbles: true, cancelable: true }) as PointerEvent;
    Object.assign(back, { pointerId: 3, pointerType: "touch", clientX: 999, clientY: 60 });
    host.dispatchEvent(back);
    expect(host.scrollLeft).toBe(0);

    // A new drag decides afresh.
    const again = new Event("pointerup", { bubbles: true }) as PointerEvent;
    Object.assign(again, { pointerId: 3, pointerType: "touch", clientX: 999, clientY: 60 });
    host.dispatchEvent(again);
    const nextDown = new Event("pointerdown", { bubbles: true }) as PointerEvent;
    Object.assign(nextDown, { pointerId: 4, pointerType: "touch", clientX: 208, clientY: 300 });
    host.dispatchEvent(nextDown);
    const nextMove = new Event("pointermove", { bubbles: true, cancelable: true }) as PointerEvent;
    Object.assign(nextMove, { pointerId: 4, pointerType: "touch", clientX: 204, clientY: 244 });
    host.dispatchEvent(nextMove);
    expect(scrollLines).toHaveBeenCalledWith(4);
  });

  it("moves nothing until the drag has left the axis slack", () => {
    // The pixels before a gesture has an axis belong to neither: scrolling
    // them was what claimed a sideways drag as a stunted vertical one, so the
    // horizontal pan never started.
    vi.stubGlobal("PointerEvent", class PointerEvent {});
    const host = document.createElement("div");
    Object.defineProperty(host, "clientWidth", { get: () => 380 });
    Object.defineProperty(host, "scrollWidth", { get: () => 980 });
    Object.defineProperty(host, "clientHeight", { get: () => 340 });
    Object.defineProperty(host, "scrollHeight", { get: () => 640 });
    host.scrollTop = 100;
    const scrollLines = vi.fn();
    installTerminalTouchScroll(host, { scrollLines });

    const down = new Event("pointerdown", { bubbles: true }) as PointerEvent;
    Object.assign(down, { pointerId: 5, pointerType: "touch", clientX: 200, clientY: 200 });
    host.dispatchEvent(down);
    const jitter = new Event("pointermove", { bubbles: true, cancelable: true }) as PointerEvent;
    Object.assign(jitter, { pointerId: 5, pointerType: "touch", clientX: 205, clientY: 196 });
    host.dispatchEvent(jitter);
    expect(host.scrollLeft).toBe(0);
    expect(host.scrollTop).toBe(100);
    expect(scrollLines).not.toHaveBeenCalled();
    // The drag is still this handler's, so xterm never sees the wobble.
    expect(jitter.defaultPrevented).toBe(true);

    // Past the slack it commits, and the pan starts from the touch-down.
    const settled = new Event("pointermove", { bubbles: true, cancelable: true }) as PointerEvent;
    Object.assign(settled, { pointerId: 5, pointerType: "touch", clientX: 190, clientY: 260 });
    host.dispatchEvent(settled);
    expect(host.scrollTop).toBe(40);
    expect(host.scrollLeft).toBe(0);
  });

  it("keeps the same drag's touch events away from xterm's own touch scrolling", () => {
    // A phone fires Touch Events alongside Pointer Events. xterm listens for
    // them on its element inside the host and scrolls its viewport by the raw
    // delta, so the pointer path alone scrolled every drag twice.
    vi.stubGlobal("PointerEvent", class PointerEvent {});
    const host = document.createElement("div");
    const xtermElement = document.createElement("div");
    host.appendChild(xtermElement);
    const reachedXterm = vi.fn();
    xtermElement.addEventListener("touchstart", reachedXterm);
    xtermElement.addEventListener("touchmove", reachedXterm);
    const remove = installTerminalTouchScroll(host, { scrollLines: vi.fn() });

    const start = new Event("touchstart", { bubbles: true, cancelable: true });
    xtermElement.dispatchEvent(start);
    const move = new Event("touchmove", { bubbles: true, cancelable: true });
    xtermElement.dispatchEvent(move);
    expect(reachedXterm).not.toHaveBeenCalled();
    // Only the propagation is stopped: what the browser does with the gesture
    // (the host's `touch-action`) is untouched.
    expect(move.defaultPrevented).toBe(false);

    remove();
    xtermElement.dispatchEvent(new Event("touchmove", { bubbles: true }));
    expect(reachedXterm).toHaveBeenCalledTimes(1);
  });

  it("scrolls a pen (the iPad's Pencil) drag like a finger's", () => {
    vi.stubGlobal("PointerEvent", class PointerEvent {});
    const host = document.createElement("div");
    const scrollLines = vi.fn();
    installTerminalTouchScroll(host, { scrollLines });
    const down = new Event("pointerdown", { bubbles: true }) as PointerEvent;
    Object.assign(down, { pointerId: 2, pointerType: "pen", clientY: 200 });
    host.dispatchEvent(down);
    const move = new Event("pointermove", { bubbles: true, cancelable: true }) as PointerEvent;
    Object.assign(move, { pointerId: 2, pointerType: "pen", clientY: 144 });
    host.dispatchEvent(move);
    expect(scrollLines).toHaveBeenCalledWith(4);
    expect(move.defaultPrevented).toBe(true);
  });

  it("moves history at the rendered row height when the terminal reports one", () => {
    vi.stubGlobal("PointerEvent", class PointerEvent {});
    const host = document.createElement("div");
    const scrollLines = vi.fn();
    installTerminalTouchScroll(host, { scrollLines, lineHeight: () => 17 });
    pointer(host, "pointerdown", 6, 0, 200);
    // 50px is two 17px rows and 16px toward a third, not three 14px rows.
    pointer(host, "pointermove", 6, 0, 150);
    expect(scrollLines).toHaveBeenLastCalledWith(2);
    // The 16px left over make a row with the next 1px.
    pointer(host, "pointermove", 6, 0, 149);
    expect(scrollLines).toHaveBeenLastCalledWith(1);
    expect(scrollLines).toHaveBeenCalledTimes(2);
  });

  it("scrolls a diagonal drag vertically when there are no columns to pan to", () => {
    // A thumb's drag arcs. On a screen that fits the phone's width, locking
    // its first pixels onto the sideways axis left the gesture moving nothing.
    vi.stubGlobal("PointerEvent", class PointerEvent {});
    const host = document.createElement("div");
    Object.defineProperty(host, "clientWidth", { get: () => 380 });
    Object.defineProperty(host, "scrollWidth", { get: () => 380 });
    const scrollLines = vi.fn();
    installTerminalTouchScroll(host, { scrollLines });
    pointer(host, "pointerdown", 8, 100, 200);
    pointer(host, "pointermove", 8, 70, 172);
    expect(scrollLines).toHaveBeenCalledWith(2);
  });

  describe("a released flick", () => {
    let frames: FrameRequestCallback[] = [];
    let clock = 0;
    beforeEach(() => {
      frames = [];
      clock = 0;
      vi.stubGlobal("PointerEvent", class PointerEvent {});
      vi.stubGlobal("performance", { now: () => clock });
      vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
      vi.stubGlobal("cancelAnimationFrame", (id: number) => { frames[id - 1] = () => {}; });
    });
    /** Runs the frames queued so far, `step` ms apart. */
    const runFrames = (count: number, step = 16) => {
      for (let index = 0; index < count; index += 1) {
        const queued = frames.length;
        clock += step;
        frames[queued - 1]?.(clock);
      }
    };
    const flick = (host: HTMLElement, id: number, from: number, to: number, ms: number) => {
      pointer(host, "pointerdown", id, 0, from);
      const steps = 4;
      for (let index = 1; index <= steps; index += 1) {
        clock += ms / steps;
        pointer(host, "pointermove", id, 0, from + ((to - from) * index) / steps);
      }
    };

    it("glides on through the history after the finger lifts, and slows to a stop", () => {
      const host = document.createElement("div");
      const scrollLines = vi.fn();
      installTerminalTouchScroll(host, { scrollLines, lineHeight: () => 17 });
      // 200px in 80ms up the glass: toward the newest rows, 2.5px/ms.
      flick(host, 1, 400, 200, 80);
      const dragged = scrollLines.mock.calls.reduce((sum, [lines]) => sum + (lines as number), 0);
      pointer(host, "pointerup", 1, 0, 200);
      runFrames(10);
      const glided = scrollLines.mock.calls.reduce((sum, [lines]) => sum + (lines as number), 0) - dragged;
      expect(glided).toBeGreaterThan(5);
      // It stops on its own: no frame is asked for once the speed has gone.
      runFrames(400);
      const settled = frames.length;
      runFrames(5);
      expect(frames.length).toBe(settled);
    });

    it("stops the glide at the next touch", () => {
      const host = document.createElement("div");
      const scrollLines = vi.fn();
      installTerminalTouchScroll(host, { scrollLines });
      flick(host, 1, 400, 200, 80);
      pointer(host, "pointerup", 1, 0, 200);
      pointer(host, "pointerdown", 2, 0, 300);
      const before = scrollLines.mock.calls.length;
      runFrames(10);
      expect(scrollLines.mock.calls.length).toBe(before);
    });

    it("does not glide after a drag the finger rested at the end of, or a cancelled one", () => {
      const host = document.createElement("div");
      const scrollLines = vi.fn();
      installTerminalTouchScroll(host, { scrollLines });
      flick(host, 1, 400, 200, 80);
      clock += 200;
      pointer(host, "pointerup", 1, 0, 200);
      expect(frames).toHaveLength(0);

      flick(host, 2, 400, 200, 80);
      pointer(host, "pointercancel", 2, 0, 200);
      expect(frames).toHaveLength(0);
    });
  });

  it("leaves mouse pointers alone", () => {
    vi.stubGlobal("PointerEvent", class PointerEvent {});
    const host = document.createElement("div");
    const scrollLines = vi.fn();
    installTerminalTouchScroll(host, { scrollLines });
    const down = new Event("pointerdown", { bubbles: true }) as PointerEvent;
    Object.assign(down, { pointerId: 1, pointerType: "mouse", clientY: 200 });
    host.dispatchEvent(down);
    const move = new Event("pointermove", { bubbles: true }) as PointerEvent;
    Object.assign(move, { pointerId: 1, pointerType: "mouse", clientY: 100 });
    host.dispatchEvent(move);
    expect(scrollLines).not.toHaveBeenCalled();
  });
});
