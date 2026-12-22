/**
 * `ModelView` on the REAL core (only the WebGL renderer is faked): a click on
 * the model picks a measure point, a move or a drag never does (safety S10).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({ mockInvoke: vi.fn(), bytes: null as ArrayBuffer | null }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.mockInvoke }));
vi.mock("../../stores/windows", () => ({
  useWindowsStore: { getState: () => ({ openFile: () => Promise.resolve() }) },
}));
vi.mock("../../lib/useDiskReloadPoll", () => ({
  DISK_RELOAD_POLL_MS: 1500,
  useDiskReloadPoll: () => ({ current: null }),
}));
vi.mock("../../../shared/model3d", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../shared/model3d")>();
  const fake = () => ({
    domElement: null,
    localClippingEnabled: false,
    setPixelRatio: () => {},
    setSize: () => {},
    setClearColor: () => {},
    // What WebGLRenderer.render does first: bring the camera's matrix up to date.
    render: (scene: { updateMatrixWorld(f?: boolean): void }, camera: { updateMatrixWorld(f?: boolean): void }) => {
      scene.updateMatrixWorld(true);
      camera.updateMatrixWorld(true);
    },
    dispose: () => {},
    forceContextLoss: () => {},
  });
  class RigStage extends actual.ModelStage {
    constructor(canvas: HTMLCanvasElement, opts: ConstructorParameters<typeof actual.ModelStage>[1]) {
      super(canvas, { ...opts, createRenderer: fake as never });
    }
  }
  return { ...actual, ModelStage: RigStage };
});

import { ModelView } from "../../components/embed/ModelView";
import { asciiStl, cubeTriangles } from "../../../shared/model3d/testModels";

let frames: FrameRequestCallback[] = [];
function flushFrames() {
  const run = frames;
  frames = [];
  for (const cb of run) cb(0);
}

function pointer(canvas: HTMLElement, type: string, x: number, y: number) {
  const e = new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true });
  Object.defineProperty(e, "pointerId", { value: 1 });
  Object.defineProperty(e, "pointerType", { value: "mouse" });
  canvas.dispatchEvent(e);
}

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  Object.defineProperty(HTMLCanvasElement.prototype, "clientWidth", { value: 200, configurable: true });
  Object.defineProperty(HTMLCanvasElement.prototype, "clientHeight", { value: 200, configurable: true });
  HTMLCanvasElement.prototype.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200, x: 0, y: 0, toJSON() {} }) as DOMRect;
  HTMLCanvasElement.prototype.setPointerCapture = vi.fn();
  HTMLCanvasElement.prototype.releasePointerCapture = vi.fn();
  HTMLCanvasElement.prototype.hasPointerCapture = vi.fn(() => false);
  h.bytes = asciiStl(cubeTriangles(10));
  h.mockInvoke.mockImplementation((cmd: string) => {
    if (cmd === "read_file_bytes") return Promise.resolve(h.bytes);
    if (cmd === "file_size") return Promise.resolve(h.bytes!.byteLength);
    return Promise.resolve(null);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ModelView measure picks (real core)", () => {
  it("picks on a click, never on a move or a drag", async () => {
    render(<ModelView path="/p/cube.stl" onOpenExternally={() => {}} />);
    await waitFor(() => expect(screen.getByText("Fit")).toBeTruthy(), { timeout: 5000 });
    expect(screen.getByText(/10 × 10 × 10/)).toBeTruthy();
    const canvas = document.querySelector("canvas")!;
    act(() => flushFrames()); // the first draw settles the camera the picks ray from
    fireEvent.click(screen.getByText("Measure", { selector: "button" }));
    expect(screen.getByText("Click two points on the model")).toBeTruthy();

    // Moving over the model, and a drag, pick nothing.
    act(() => {
      pointer(canvas, "pointermove", 100, 100);
      pointer(canvas, "pointermove", 110, 100);
      pointer(canvas, "pointerdown", 100, 100);
      pointer(canvas, "pointermove", 120, 100);
      pointer(canvas, "pointerup", 130, 100);
    });
    expect(screen.queryByText("Clear")).toBeNull();
    expect(screen.getByText("Click two points on the model")).toBeTruthy();
    act(() => flushFrames()); // the drag orbited: draw it, as the browser's next frame would

    // A click picks one point (Clear appears), a second gives a distance.
    act(() => {
      pointer(canvas, "pointerdown", 100, 100);
      pointer(canvas, "pointerup", 100, 100);
    });
    expect(screen.getByText("Clear")).toBeTruthy();
    act(() => {
      pointer(canvas, "pointerdown", 110, 100);
      pointer(canvas, "pointerup", 110, 100);
    });
    expect(screen.getByText(/^Distance /)).toBeTruthy();

    fireEvent.keyDown(document.querySelector("canvas")!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByText(/^Distance /)).toBeNull());
  });
});
