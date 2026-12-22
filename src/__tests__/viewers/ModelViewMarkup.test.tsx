/**
 * Mark up on the 3D model viewer (`ModelView`, docs/model_markup_plan.md): the
 * stage is faked (WebGL is not available here). Checked: the toggle shows where
 * Mark up is offered and nowhere else; entering freezes the current view as a
 * picture and puts the marking layer over it; a view the marks were drawn on
 * is restored at its stored size; leaving gives the live model back.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  stages: [] as Array<Record<string, unknown>>,
  parse: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: h.mockInvoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../../stores/windows", () => ({
  useWindowsStore: { getState: () => ({ openFile: () => Promise.resolve() }) },
}));
vi.mock("../../lib/useDiskReloadPoll", () => ({
  DISK_RELOAD_POLL_MS: 1500,
  useDiskReloadPoll: () => ({ current: null }),
}));
vi.mock("../../../shared/model3d", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../shared/model3d")>();
  const LIVE = { v: 1, position: [0, 0, 100], target: [0, 0, 0], up: "z", mode: "smooth", cut: null };
  class FakeStage {
    canvas: HTMLCanvasElement;
    mode = "smooth";
    upAxis: "y" | "z" = "z";
    constructor(canvas: HTMLCanvasElement) {
      this.canvas = canvas;
      h.stages.push(this as unknown as Record<string, unknown>);
    }
    show = vi.fn(() => ({ triangles: 12, vertices: 8, size: [10, 20, 30] as [number, number, number] }));
    fit = vi.fn();
    setMode = vi.fn();
    setUpAxis = vi.fn();
    setCut = vi.fn();
    setMeasuring = vi.fn();
    clearMeasure = vi.fn();
    setColors = vi.fn();
    setActive = vi.fn();
    setInteractive = vi.fn();
    view = vi.fn(() => LIVE);
    setView = vi.fn();
    snapshot = vi.fn(() => ({ toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(["png"], { type: "image/png" })) }));
    dispose = vi.fn();
  }
  return { ...actual, ModelStage: FakeStage, parseModel: h.parse };
});

import { ModelView } from "../../components/embed/ModelView";
import { FileScopeContext, PaneVisibleContext } from "../../lib/files/fileAccess";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { useActivityStore } from "../../stores/activity";
import { useSettingsStore } from "../../stores/settings";
import { EMPTY_LAYER, addMark } from "../../../mobile-web/src/markup/layer";
import type { ModelViewState } from "../../../shared/model3d";
import { markupsFake } from "../helpers/markupsFake";

type Stage = {
  setInteractive: ReturnType<typeof vi.fn>;
  setView: ReturnType<typeof vi.fn>;
  view: ReturnType<typeof vi.fn>;
  snapshot: ReturnType<typeof vi.fn>;
  setMeasuring: ReturnType<typeof vi.fn>;
};
const stage = () => h.stages[h.stages.length - 1] as unknown as Stage;

const PATH = "/home/u/parts/bracket.stl";
const STORED: ModelViewState = { v: 1, position: [60, 40, 80], target: [0, 5, 0], up: "y", mode: "wireframe", cut: null };
let markups = markupsFake();

function ui(scope: string | null = "proj") {
  return (
    <FileScopeContext.Provider value={scope}>
      <PaneVisibleContext.Provider value>
        <ModelView path={PATH} onOpenExternally={() => {}} />
      </PaneVisibleContext.Provider>
    </FileScopeContext.Provider>
  );
}
async function ready(scope: string | null = "proj") {
  const view = render(ui(scope));
  await waitFor(() => expect(screen.getByText("Fit")).toBeTruthy());
  return view;
}
const markUp = () => screen.queryByRole("button", { name: /Mark up/ }) as HTMLButtonElement | null;

let objectUrls = 0;
const sizes = { w: 800, h: 500 };

beforeEach(() => {
  vi.clearAllMocks();
  h.stages.length = 0;
  objectUrls = 0;
  markups = markupsFake();
  h.parse.mockImplementation(() => Promise.resolve({ format: "stl", object: {}, triangles: 12, vertices: 8, dispose: vi.fn() }));
  h.mockInvoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    const fromMarkups = markups.handle(cmd, args);
    if (fromMarkups) return fromMarkups;
    if (cmd === "read_file_bytes") return [1, 2, 3];
    if (cmd === "file_size") return 1000;
    if (cmd === "file_mtime") return 1_790_000_000;
    return null;
  });
  vi.stubGlobal("devicePixelRatio", 1);
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => sizes.w });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => sizes.h });
  URL.createObjectURL = vi.fn(() => `blob:snap-${++objectUrls}`);
  URL.revokeObjectURL = vi.fn();
  useTabsStore.setState({ tabsByScope: { proj: [{ key: "t1", label: "Claude", cmd: "claude", cwd: "/home/u/parts", kind: "agent", scheduleTargetId: "s1" } as TabEntry] } });
  useActivityStore.setState({ busyByTab: {}, attentionByTab: {} });
  useSettingsStore.setState({ settings: null });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth;
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight;
});

describe("ModelView Mark up toggle", () => {
  it("shows where Mark up is offered, with its untested pill", async () => {
    await ready();
    expect(markUp()).toBeTruthy();
    expect(markUp()!.disabled).toBe(false);
    expect(document.querySelectorAll(".untested-tag").length).toBeGreaterThanOrEqual(4);
  });

  it("is absent in the root scope", async () => {
    await ready("root");
    expect(markUp()).toBeNull();
  });
});

describe("ModelView Mark up", () => {
  it("freezes the current view as a picture with the marking layer over it", async () => {
    await ready();
    fireEvent.click(markUp()!);
    await waitFor(() => expect(document.querySelector(".model-view-snapshot-img")).toBeTruthy());
    // The camera as it is, at the stage's own size.
    expect(stage().setView).not.toHaveBeenCalled();
    expect(stage().snapshot).toHaveBeenCalledWith(800, 500);
    expect(stage().setInteractive).toHaveBeenLastCalledWith(false);
    const img = document.querySelector(".model-view-snapshot-img") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("blob:snap-1");
    // The picture is the page: the layer mounts once it has loaded.
    fireEvent.load(img);
    await waitFor(() => expect(document.querySelector(".file-viewer-image-markup")).toBeTruthy());
    // The model's own buttons wait while marking.
    expect((screen.getByText("Fit") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByText("Measure") as HTMLButtonElement).closest("button")!.disabled).toBe(true);
  });

  it("restores the view the marks were drawn on, at the stored page size", async () => {
    markups.seed(PATH, addMark(EMPTY_LAYER, 1, [640, 360], { kind: "box", color: "red", rect: [10, 10, 50, 30] }), {
      kind: "model",
      view: STORED,
      fingerprint: { size: 3, modified: 1_790_000_000 },
    });
    await ready();
    // The marks are read once the pane is shown; wait for the toggle's object.
    await waitFor(() => expect(h.mockInvoke.mock.calls.some(([cmd]) => cmd === "markups_read")).toBe(true));
    fireEvent.click(markUp()!);
    await waitFor(() => expect(stage().snapshot).toHaveBeenCalled());
    expect(stage().setView).toHaveBeenCalledWith(STORED);
    expect(stage().snapshot).toHaveBeenCalledWith(640, 360);
    expect(await screen.findByText(/already carries marks/)).toBeTruthy();
  });

  it("leaving gives the live model back as it was", async () => {
    markups.seed(PATH, addMark(EMPTY_LAYER, 1, [640, 360], { kind: "box", color: "red", rect: [10, 10, 50, 30] }), {
      kind: "model",
      view: STORED,
      fingerprint: { size: 3, modified: 1_790_000_000 },
    });
    await ready();
    await waitFor(() => expect(h.mockInvoke.mock.calls.some(([cmd]) => cmd === "markups_read")).toBe(true));
    fireEvent.click(markUp()!);
    await waitFor(() => expect(document.querySelector(".model-view-snapshot-img")).toBeTruthy());
    fireEvent.click(markUp()!);
    await waitFor(() => expect(document.querySelector(".model-view-snapshot-img")).toBeNull());
    expect(stage().setInteractive).toHaveBeenLastCalledWith(true);
    // The camera before the stored view replaced it comes back.
    expect(stage().setView).toHaveBeenLastCalledWith(expect.objectContaining({ position: [0, 0, 100], up: "z" }));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:snap-1");
    expect((screen.getByText("Fit") as HTMLButtonElement).disabled).toBe(false);
  });

  it("goes back to the live model, with a word, when the stage cannot draw the view", async () => {
    await ready();
    stage().snapshot.mockReturnValueOnce(null);
    fireEvent.click(markUp()!);
    expect(await screen.findByText(/could not be captured/)).toBeTruthy();
    await waitFor(() => expect(stage().setInteractive).toHaveBeenLastCalledWith(true));
    expect(document.querySelector(".model-view-snapshot-img")).toBeNull();
  });
});
