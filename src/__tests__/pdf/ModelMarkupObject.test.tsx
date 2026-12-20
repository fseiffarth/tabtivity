/**
 * Mark up on a 3D model (`usePdfMarkup` with `isModel`, docs/model_markup_plan.md):
 * the object is kind `model` and carries the camera the picture was rendered
 * from. The view rides the first write while the object is new or holds no
 * marks; once it holds a mark it is the object's, locked, and a different view
 * is never sent. Submit is the picture Submit: the marks alone plus the
 * snapshot with them drawn on.
 */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  queuePromptForTab: vi.fn(),
  holdPhonePrompt: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../../stores/agents/agentPrompts", () => ({ queuePromptForTab: mocks.queuePromptForTab }));
vi.mock("../../lib/agents/phoneHolds", () => ({ holdPhonePrompt: mocks.holdPhonePrompt }));
vi.mock("../../../mobile-web/src/markup/rasterize", async (original) => ({
  ...(await original<typeof import("../../../mobile-web/src/markup/rasterize")>()),
  layerPng: vi.fn(async () => new Blob(["layer"], { type: "image/png" })),
  composedPng: vi.fn(async () => new Blob(["composed"], { type: "image/png" })),
}));

import { usePdfMarkup } from "../../components/embed/pdf/usePdfMarkup";
import { useActivityStore } from "../../stores/activity";
import { useSettingsStore } from "../../stores/settings";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { EMPTY_LAYER, addMark, type Mark } from "../../../mobile-web/src/markup/layer";
import type { ModelViewState } from "../../../shared/model3d";
import { markupsFake } from "../helpers/markupsFake";

const PATH = "/home/u/parts/bracket.stl";
const SIZE: [number, number] = [1280, 720];
const STROKE: Mark = { kind: "ink", color: "red", width: 4, points: [[10, 10, 0.5], [90, 60, 0.5]] };
const BOX: Mark = { kind: "box", color: "yellow", rect: [100, 200, 50, 10] };
const VIEW_A: ModelViewState = { v: 1, position: [0, 0, 100], target: [0, 0, 0], up: "y", mode: "smooth", cut: null };
const VIEW_B: ModelViewState = { v: 1, position: [60, 40, 80], target: [0, 5, 0], up: "z", mode: "wireframe", cut: { axis: "x", at: 0.4, flip: false } };
const IMAGE = document.createElement("img");
const SENT_SIZE = 1_000_000;

let markups = markupsFake();

function mount(modelView: ModelViewState | null) {
  return renderHook(
    ({ view }: { view: ModelViewState | null }) =>
      usePdfMarkup({
        projectId: "p1",
        scope: "p1",
        path: PATH,
        active: true,
        visible: true,
        pageCount: 1,
        docSize: SENT_SIZE,
        docVersion: 0,
        picture: IMAGE,
        isPicture: true,
        isModel: true,
        modelView: view,
      }),
    { initialProps: { view: modelView } },
  );
}
type Mounted = ReturnType<typeof mount>;

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
async function loaded(view: Mounted) {
  await waitFor(() => expect(view.result.current.loaded).toBe(true));
  await waitFor(() => expect(mocks.invoke.mock.calls.filter(([name]) => name === "file_mtime")).toHaveLength(1));
  await flush();
}
const draw = (view: Mounted, mark: Mark) => act(() => { view.result.current.edit.add(1, SIZE, mark); });

beforeEach(() => {
  markups = markupsFake();
  mocks.invoke.mockReset();
  mocks.invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    const fromMarkups = markups.handle(command, args);
    if (fromMarkups) return fromMarkups;
    if (command === "file_mtime") return 1_790_000_000;
    if (command === "pdf_markup_submit") {
      return markups.submitted(args, { prompt: "Look at the rendered view.", marked: null, mode: "list", noUndo: "not_pdf" });
    }
    return null;
  });
  mocks.queuePromptForTab.mockReset();
  mocks.queuePromptForTab.mockResolvedValue({ pruned: 0, id: "sched-1" });
  mocks.holdPhonePrompt.mockReset();
  useTabsStore.setState({ tabsByScope: { p1: [{ key: "t1", label: "Claude", cmd: "claude", cwd: "/home/u/parts", kind: "agent", scheduleTargetId: "s1" } as TabEntry] } });
  useActivityStore.setState({ busyByTab: {}, attentionByTab: {} });
  useSettingsStore.setState({ settings: null });
});
afterEach(() => cleanup());

describe("a model's markup object", () => {
  it("is kind model, and the first write carries the view it was drawn on", async () => {
    const view = mount(VIEW_A);
    await loaded(view);
    expect(view.result.current.picture).toBe(true);
    expect(view.result.current.model).toBe(true);
    expect(view.result.current.lockedView).toBeNull();
    draw(view, STROKE);
    await waitFor(() => expect(markups.saves).toHaveLength(1));
    const change = markups.saves[0].change;
    expect(change.kind).toBe("model");
    expect(change.view).toEqual(VIEW_A);
    expect(change.pages?.[1]?.marks).toEqual([STROKE]);
    // Once the object holds the mark, the view is locked and is not sent again.
    await waitFor(() => expect(view.result.current.lockedView).toEqual(VIEW_A));
    draw(view, BOX);
    await waitFor(() => expect(markups.saves).toHaveLength(2));
    expect(markups.saves[1].change.view).toBeUndefined();
  });

  it("never sends another view once the object holds marks", async () => {
    markups.seed(PATH, addMark(EMPTY_LAYER, 1, SIZE, STROKE), { kind: "model", view: VIEW_A });
    // The picture on screen was rendered from a different camera.
    const view = mount(VIEW_B);
    await loaded(view);
    expect(view.result.current.lockedView).toEqual(VIEW_A);
    draw(view, BOX);
    await waitFor(() => expect(markups.saves).toHaveLength(1));
    expect(markups.saves[0].change.view).toBeUndefined();
    expect(markups.objects.get(PATH)?.view).toEqual(VIEW_A);
  });

  it("an object with no marks has no locked view", async () => {
    const view = mount(VIEW_A);
    await loaded(view);
    expect(view.result.current.lockedView).toBeNull();
    expect(markups.saves).toHaveLength(0);
  });

  it("Submit is the picture Submit, and the new object is written with its kind and view", async () => {
    const view = mount(VIEW_B);
    await loaded(view);
    draw(view, STROKE);
    await waitFor(() => expect(markups.saves).toHaveLength(1));
    await waitFor(() => expect(view.result.current.sendable).toEqual([1]));
    await act(async () => { await view.result.current.submit(); });
    const call = mocks.invoke.mock.calls.find(([command]) => command === "pdf_markup_submit");
    expect(call).toBeTruthy();
    const args = call![1] as { pages: unknown; picturePng: string; markup?: { change: { kind?: string; view?: unknown } } };
    expect(args.pages).toEqual([{ n: 1, size: SIZE, marks: [STROKE], layerPng: btoa("layer") }]);
    expect(args.picturePng).toBe(btoa("composed"));
    expect(mocks.queuePromptForTab).toHaveBeenCalledWith("p1", "s1", "Look at the rendered view.");
    // The object already holds the first write's view: the Submit's own change leaves it be.
    expect(args.markup?.change.view).toBeUndefined();
    expect(markups.objects.get(PATH)?.view).toEqual(VIEW_B);
  });
});
