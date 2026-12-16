/**
 * `AudienceInk`, the projector's half of the mirrored marker/laser: it asks for
 * the strokes already drawn once it listens, maps slide fractions onto ITS slide
 * box (not its stage), scales widths with that box, and wipes on `off`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

type Handler = (e: { payload: unknown }) => void;
const { emit, handlers } = vi.hoisted(() => ({
  emit: vi.fn(async () => {}),
  handlers: new Map<string, (e: { payload: unknown }) => void>(),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, h: Handler) => {
    handlers.set(name, h);
    return () => handlers.delete(name);
  }),
  emit,
}));

import { AudienceInk } from "../../components/embed/deck/AudienceInk";
import { PRESENT_INK_READY, presentInkEvent, type PresentInk } from "../../lib/viewers/deck/present";

const LABEL = "present-xyz";
/** Every canvas call, per canvas, as [method, ...args] or ["set", prop, value]. */
let log: Map<HTMLCanvasElement, unknown[][]>;

beforeEach(() => {
  emit.mockClear();
  handlers.clear();
  log = new Map();
  HTMLCanvasElement.prototype.getContext = vi.fn(function (this: HTMLCanvasElement) {
    const calls = log.get(this) ?? [];
    log.set(this, calls);
    return new Proxy(
      {},
      {
        get: (_t, key) => (...args: unknown[]) => calls.push([String(key), ...args]),
        set: (_t, key, value) => {
          calls.push(["set", String(key), value]);
          return true;
        },
      },
    );
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;
});
afterEach(cleanup);

async function mount() {
  const r = render(
    <div className="presentation-host">
      <div data-ink-frame="" />
      <AudienceInk label={LABEL} />
    </div>,
  );
  const frame = r.container.querySelector<HTMLElement>("[data-ink-frame]")!;
  // Projector: a 1600×900 slide letterboxed 90 px down.
  frame.getBoundingClientRect = () => ({ left: 0, top: 90, width: 1600, height: 900 }) as DOMRect;
  await act(async () => {});
  const send = (msg: PresentInk) => act(() => handlers.get(presentInkEvent(LABEL))!({ payload: msg }));
  const [ink] = r.container.querySelectorAll("canvas");
  return { ...r, send, ink };
}

describe("AudienceInk", () => {
  it("asks for the strokes already drawn once it is listening", async () => {
    await mount();
    expect(handlers.has(presentInkEvent(LABEL))).toBe(true);
    expect(emit).toHaveBeenCalledWith(PRESENT_INK_READY, { label: LABEL });
  });

  it("paints strokes on its own slide box, at a width relative to it", async () => {
    const { send, ink } = await mount();
    log.get(ink)!.length = 0;
    send({ kind: "strokes", strokes: [{ color: "#0f0", w: 0.01, a: 0.5, pts: [[0.5, 0.5], [1, 1]] }] });
    const calls = log.get(ink)!;
    const dpr = window.devicePixelRatio || 1;
    expect(calls).toContainEqual(["set", "lineWidth", 16 * dpr]);
    expect(calls).toContainEqual(["moveTo", 800 * dpr, (90 + 450) * dpr]);
    expect(calls).toContainEqual(["lineTo", 1600 * dpr, (90 + 900) * dpr]);
    // Clipped to the slide, so a stroke run off its edge ends there.
    expect(calls).toContainEqual(["rect", 0, 90 * dpr, 1600 * dpr, 900 * dpr]);
  });

  it("shows a streamed draft, and wipes everything on off", async () => {
    const { send, ink } = await mount();
    send({ kind: "draft", id: 1, color: "#ff0", w: 0.02, a: 0.4, start: 0, pts: [[0, 0]] });
    log.get(ink)!.length = 0;
    send({ kind: "draft", id: 1, color: "#ff0", w: 0.02, a: 0.4, start: 1, pts: [[0.25, 0]] });
    expect(log.get(ink)!.filter((c) => c[0] === "lineTo")).toContainEqual(["lineTo", 400 * (window.devicePixelRatio || 1), 90 * (window.devicePixelRatio || 1)]);
    log.get(ink)!.length = 0;
    send({ kind: "off" });
    const calls = log.get(ink)!;
    expect(calls.some((c) => c[0] === "clearRect")).toBe(true);
    expect(calls.some((c) => c[0] === "stroke")).toBe(false);
  });

  it("paints nothing when there is no slide on screen", async () => {
    const { send, ink, container } = await mount();
    container.querySelector("[data-ink-frame]")!.remove();
    log.get(ink)!.length = 0;
    send({ kind: "strokes", strokes: [{ color: "#0f0", w: 0.01, a: 0.5, pts: [[0.5, 0.5]] }] });
    expect(log.get(ink)!.some((c) => c[0] === "stroke")).toBe(false);
  });
});
