/**
 * The desktop markup's load / save / restamp protocol over the file's markup
 * object (`usePdfMarkup` + `mobile-web/src/markup/sync.ts`,
 * `docs/markup_objects_plan.md` §1.2, §4): an object just read is never
 * written straight back; the first change is written (only its pages),
 * stamped with the fingerprint read after the load (or once it arrives); a
 * stored fingerprint that differs from the file's says `changed` — for marks
 * only; `beforeReload()` mutes that, writes changes made while it waits with
 * the old fingerprint, and stamps the new one (even a new object equal in
 * value) once more, clearing `changed`; a failed write shows "unsaved" and is
 * not retried until the next change; a layer an older build kept in
 * IndexedDB is adopted into the object once (§7).
 */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import { usePdfMarkup } from "../../components/embed/pdf/usePdfMarkup";
import { useActivityStore } from "../../stores/activity";
import { useSettingsStore } from "../../stores/settings";
import { useTabsStore } from "../../stores/tabs";
import { EMPTY_LAYER, addMark, type Layer, type Mark } from "../../../mobile-web/src/markup/layer";
import { markupsFake } from "../helpers/markupsFake";

const PATH = "/home/u/paper/paper.pdf";
const SIZE: [number, number] = [595, 842];
const STROKE: Mark = { kind: "ink", color: "red", width: 1.7, points: [[10, 10, 0.5], [40, 30, 0.5]] };
const BOX: Mark = { kind: "box", color: "yellow", rect: [100, 200, 50, 10] };
const LAYER = addMark(EMPTY_LAYER, 1, SIZE, STROKE);
const DOC_SIZE = 9_000;
const MTIME = 1_790_000_000;

let markups = markupsFake();
/** What `file_mtime` answers, and a gate it waits on when a test holds it. */
let mtime = MTIME;
let gate: Promise<void> | null = null;
/** The next `markups_save` fails with this, once. */
let failNext: string | null = null;
const seed = (layer: Layer, modified = MTIME) => markups.seed(PATH, layer, { fingerprint: { size: DOC_SIZE, modified } });
const saves = () => markups.saves;
const marksOf = (index: number) => saves()[index].change.pages?.[1]?.marks;

function mount() {
  return renderHook(
    ({ docVersion }: { docVersion: number }) =>
      usePdfMarkup({ projectId: "p1", scope: "p1", path: PATH, active: true, visible: true, pageCount: 3, docSize: DOC_SIZE, docVersion }),
    { initialProps: { docVersion: 0 } },
  );
}
type Mounted = ReturnType<typeof mount>;

/** Waits for the object to be read and the file's fingerprint after it. */
async function ready(view: Mounted, reads = 1) {
  await waitFor(() => expect(view.result.current.markupId).not.toBeNull());
  await waitFor(() => expect(mocks.invoke.mock.calls.filter(([name]) => name === "file_mtime")).toHaveLength(reads));
  await flush();
}
/** Lets the promise chains behind the effects settle. */
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const draw = (view: Mounted, mark: Mark) => act(() => { view.result.current.edit.add(1, SIZE, mark); });

beforeEach(() => {
  mtime = MTIME;
  gate = null;
  failNext = null;
  markups = markupsFake();
  seed(LAYER);
  mocks.invoke.mockReset();
  mocks.invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    if (command === "markups_save" && failNext) {
      const code = failNext;
      failNext = null;
      throw code;
    }
    const fromMarkups = markups.handle(command, args);
    if (fromMarkups) return fromMarkups;
    if (command === "file_mtime") {
      const modified = mtime;
      await gate;
      return modified;
    }
    if (command === "markup_mcp_list") return [];
    return null;
  });
  useTabsStore.setState({ tabsByScope: { p1: [] } });
  useActivityStore.setState({ busyByTab: {}, attentionByTab: {} });
  useSettingsStore.setState({ settings: null });
});
afterEach(() => cleanup());

describe("desktop markup storage", () => {
  it("writes nothing back for an object it just read", async () => {
    const view = mount();
    await ready(view);
    expect(view.result.current.edit.base.pages[1].marks).toEqual([STROKE]);
    expect(mocks.invoke).toHaveBeenCalledWith("markups_read", { projectId: "p1", path: PATH });
    expect(saves()).toHaveLength(0);
    expect(view.result.current.storage).toBe("saved");
    expect(view.result.current.changed).toBe(false);
  });

  it("writes the first change — only its page — against the revision read", async () => {
    const view = mount();
    await ready(view);
    draw(view, BOX);
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0].path).toBe(PATH);
    expect(saves()[0].base).toBe(1);
    expect(marksOf(0)).toEqual([STROKE, BOX]);
    // The fingerprint has not changed: not written again.
    expect(saves()[0].change.fingerprint).toBeUndefined();
    await flush();
    expect(saves()).toHaveLength(1);
  });

  it("writes a change made before the fingerprint is read once it arrives, and only once", async () => {
    let release!: () => void;
    gate = new Promise<void>((resolve) => { release = resolve; });
    const view = mount();
    await waitFor(() => expect(view.result.current.markupId).not.toBeNull());
    draw(view, BOX);
    await flush();
    expect(saves()).toHaveLength(0);
    release();
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(marksOf(0)).toEqual([STROKE, BOX]);
    await flush();
    expect(saves()).toHaveLength(1);
  });

  it("starts an object with the first mark on a file that has none, stamped with the file", async () => {
    markups = markupsFake();
    const view = mount();
    await waitFor(() => expect(mocks.invoke.mock.calls.filter(([name]) => name === "file_mtime")).toHaveLength(1));
    await flush();
    expect(view.result.current.markupId).toBeNull();
    draw(view, BOX);
    await waitFor(() => expect(view.result.current.markupId).not.toBeNull());
    expect(saves()[0].base).toBeNull();
    expect(saves()[0].change).toMatchObject({ fingerprint: { size: DOC_SIZE, modified: MTIME }, kind: "pdf" });
  });

  it("says the marks were drawn on another version of the file — for marks, not for an empty object", async () => {
    markups = markupsFake();
    seed(LAYER, MTIME - 5);
    const marked = mount();
    await ready(marked);
    await waitFor(() => expect(marked.result.current.changed).toBe(true));
    // Nothing is written back to silence it.
    expect(saves()).toHaveLength(0);
    cleanup();

    mocks.invoke.mockClear();
    markups = markupsFake();
    const empty = renderHook(() => usePdfMarkup({ projectId: "p1", scope: "p1", path: PATH, active: true, visible: true, pageCount: 3, docSize: DOC_SIZE, docVersion: 0 }));
    await waitFor(() => expect(mocks.invoke.mock.calls.filter(([name]) => name === "file_mtime")).toHaveLength(1));
    await flush();
    expect(empty.result.current.changed).toBe(false);
  });

  it("a Reload mutes that, writes changes made while it waits, and stamps the new file once more", async () => {
    const view = mount();
    await ready(view);
    act(() => view.result.current.beforeReload());
    // The new file's fingerprint is slow.
    let release!: () => void;
    gate = new Promise<void>((resolve) => { release = resolve; });
    mtime = MTIME + 50;
    view.rerender({ docVersion: 1 });
    draw(view, BOX);
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0].change.fingerprint).toBeUndefined();
    release();
    await waitFor(() => expect(saves()).toHaveLength(2));
    expect(saves()[1].change).toEqual({ fingerprint: { size: DOC_SIZE, modified: MTIME + 50 } });
    await flush();
    // The marks now sit on the new file: not stale, nothing more written.
    expect(view.result.current.changed).toBe(false);
    expect(saves()).toHaveLength(2);
    expect(markups.objects.get(PATH)!.fingerprint).toEqual({ size: DOC_SIZE, modified: MTIME + 50 });
  });

  it("a Reload that finds the file changed since the marks still stamps it and clears 'changed'", async () => {
    markups = markupsFake();
    seed(LAYER, MTIME - 5);
    const view = mount();
    await ready(view);
    await waitFor(() => expect(view.result.current.changed).toBe(true));
    act(() => view.result.current.beforeReload());
    view.rerender({ docVersion: 1 });
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0].change).toEqual({ fingerprint: { size: DOC_SIZE, modified: MTIME } });
    await waitFor(() => expect(view.result.current.changed).toBe(false));
    await flush();
    expect(view.result.current.changed).toBe(false);
    expect(saves()).toHaveLength(1);
  });

  it("a Reload whose fingerprint read fails is not left waiting: a later read is an ordinary change, flagged and not stamped", async () => {
    const view = mount();
    await ready(view);
    act(() => view.result.current.beforeReload());
    const original = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === "file_mtime") throw new Error("gone");
      return original(command, args);
    });
    view.rerender({ docVersion: 1 });
    await flush();
    // The file really changed by the next successful read.
    mocks.invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === "file_mtime") return MTIME + 50;
      return original(command, args);
    });
    view.rerender({ docVersion: 2 });
    await waitFor(() => expect(view.result.current.changed).toBe(true));
    // The object keeps its old stamp.
    expect(saves()).toHaveLength(0);
  });

  it("shows 'unsaved' for a failed write and does not retry it until the next change", async () => {
    failNext = "markups_full";
    const view = mount();
    await ready(view);
    draw(view, BOX);
    await waitFor(() => expect(view.result.current.storage).toBe("unsaved"));
    await flush();
    expect(saves()).toHaveLength(0);
    draw(view, { kind: "box", color: "red", rect: [10, 300, 20, 20] });
    await waitFor(() => expect(saves()).toHaveLength(1));
    await waitFor(() => expect(view.result.current.storage).toBe("saved"));
    // The failed change goes with it: nothing drawn is lost.
    expect(marksOf(0)).toHaveLength(3);
  });

  it("Finish ends the markup — what waits is written first — and the next mark starts a new one", async () => {
    const view = mount();
    await ready(view);
    const first = view.result.current.markupId;
    draw(view, BOX);
    let finished = false;
    await act(async () => { finished = await view.result.current.finish(); });
    expect(finished).toBe(true);
    // The waiting mark was written before the object went.
    expect(saves().some((save) => save.change.pages?.[1]?.marks.length === 2)).toBe(true);
    expect(mocks.invoke).toHaveBeenCalledWith("markups_finish", { projectId: "p1", id: first });
    expect(markups.objects.has(PATH)).toBe(false);
    expect(view.result.current.markupId).toBeNull();
    expect(view.result.current.edit.base).toEqual(EMPTY_LAYER);
    draw(view, BOX);
    await waitFor(() => expect(view.result.current.markupId).not.toBeNull());
    expect(view.result.current.markupId).not.toBe(first);
  });

  it("takes a change made in another view in, and says undo starts over", async () => {
    const view = mount();
    await ready(view);
    draw(view, BOX);
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(view.result.current.canUndo).toBe(true);
    // The phone draws on page 2.
    markups.foreign(PATH, { pages: { 2: { size: SIZE, marks: [BOX] } } });
    const listeners = (await import("@tauri-apps/api/event")).listen as unknown as { mock: { calls: [string, (event: { payload: unknown }) => void][] } };
    const changed = listeners.mock.calls.filter(([name]) => name === "markups-changed").map(([, handler]) => handler);
    act(() => changed.forEach((handler) => handler({ payload: { projectId: "p1" } })));
    await waitFor(() => expect(view.result.current.edit.base.pages[2]?.marks).toEqual([BOX]));
    expect(view.result.current.edit.base.pages[1].marks).toEqual([STROKE, BOX]);
    expect(view.result.current.canUndo).toBe(false);
    expect(view.result.current.failure).toMatch(/changed in another view/);
  });
});
