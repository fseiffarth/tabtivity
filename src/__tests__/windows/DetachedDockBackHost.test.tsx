/**
 * A whole popout dragged back into main. The window follows the cursor, so at
 * the release the popout itself is what lies on top; the cover question names it
 * so the backend does not read that as main being covered.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { act, render, cleanup } from "@testing-library/react";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  WebviewWindow: { getByLabel: vi.fn(() => Promise.resolve(null)) },
}));
const { listeners } = vi.hoisted(() => ({
  listeners: new Map<string, (ev: { payload: unknown }) => void>(),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, fn: (ev: { payload: unknown }) => void) => {
    listeners.set(name, fn);
    return Promise.resolve(() => {});
  }),
  emit: vi.fn(() => Promise.resolve()),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    label: "main",
    scaleFactor: () => Promise.resolve(1),
    innerPosition: () => Promise.resolve({ x: 0, y: 0 }),
    outerPosition: () => Promise.resolve({ x: 0, y: 0 }),
    outerSize: () => Promise.resolve({ width: 1024, height: 768 }),
    onMoved: () => Promise.resolve(() => {}),
    onResized: () => Promise.resolve(() => {}),
  }),
  cursorPosition: () => Promise.resolve({ x: 0, y: 0 }),
}));
vi.mock("../../components/terminal/TerminalView", () => ({
  TerminalView: () => <div className="mock-terminal" />,
}));
vi.mock("../../components/files/FileBrowser", () => ({
  FileBrowser: () => <div className="mock-files" />,
}));

import { CenterPanel } from "../../components/layout/CenterPanel";
import { useTabsStore, allGroups } from "../../stores/tabs";
import { useDragStore } from "../../stores/drag/drag";
import { useProjectsStore } from "../../stores/projects";
import { DETACHED_DRAG_END, DETACHED_DRAG_START } from "../../stores/detached";

const PANEL = { left: 0, top: 0, width: 800, height: 600 };
const BAR_H = 28;
const BODY = { left: 0, top: BAR_H, width: 800, height: 600 - BAR_H };

function installGeometry(getContainer: () => HTMLElement) {
  const slot = () => getContainer().querySelector(".subwindow-pane-slot") as HTMLElement | null;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const rect = (r: typeof PANEL) =>
      ({ ...r, right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top, toJSON() {} }) as DOMRect;
    if (this.classList.contains("center-panel")) return rect(PANEL);
    if (this.classList.contains("subwindow-pane-slot")) return rect(BODY);
    if (this.classList.contains("tab")) {
      const idx = Number(this.dataset.tabIndex ?? 0);
      return rect({ left: idx * 100, top: 0, width: 100, height: BAR_H });
    }
    if (this.classList.contains("tab-bar")) return rect({ left: 0, top: 0, width: 800, height: BAR_H });
    return rect(PANEL);
  });
  document.elementFromPoint = ((_x: number, y: number) => {
    if (y < BAR_H) return getContainer().querySelector(".tab-bar");
    return slot();
  }) as typeof document.elementFromPoint;
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

const s = () => useTabsStore.getState();
const gid = (key: string) => allGroups(s().layout).find((g) => g.tabKeys.includes(key))!.id;

/** Main holds [a, b]; popout SRC holds [c]; popout DST holds [d]. */
async function mountSeeded() {
  useProjectsStore.setState({
    projects: [{ id: "p", name: "P", directory: "/p", local_file: "" } as never],
    activeId: "p",
  });
  useTabsStore.setState({
    scope: "p",
    tabsByScope: {},
    layoutByScope: {},
    focusedGroupByScope: {},
    tabs: [],
    layout: null,
    focusedGroupId: null,
    activeKey: null,
    detachedGroupsByScope: {},
  });
  s().setScope("p");
  const a = s().addTab({ label: "a", cmd: "bash", cwd: "/p", kind: "shell" });
  const b = s().addTab({ label: "b", cmd: "bash", cwd: "/p", kind: "shell" });
  const c = s().addTab({ label: "c", cmd: "bash", cwd: "/p", kind: "shell" });
  const d = s().addTab({ label: "d", cmd: "bash", cwd: "/p", kind: "shell" });
  const rootGid = gid(a.key);
  s().splitWithTab(c.key, rootGid, "right");
  s().splitWithTab(d.key, rootGid, "bottom");
  const srcId = gid(c.key);
  const dstId = gid(d.key);
  s().detachGroup(srcId, { skipBackend: true });
  s().detachGroup(dstId, { skipBackend: true });
  const src = s().detachedGroupsByScope["p"].find((e) => e.id === srcId)!;
  const dst = s().detachedGroupsByScope["p"].find((e) => e.id === dstId)!;

  let containerEl: HTMLElement;
  installGeometry(() => containerEl);
  const r = render(<CenterPanel />);
  containerEl = r.container;
  await act(async () => {
    s().setScope("root");
    s().setScope("p");
  });
  return { a, b, c, d, src, dst, container: containerEl };
}

describe("CenterPanel — whole-window dock-back", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
    useDragStore.getState().end();
    listeners.clear();
  });

  it("attaches the group with the dragged popout on top of main", async () => {
    let source = "";
    invoke.mockImplementation((cmd: string, args?: { registryId: string; coverSource?: string }) => {
      if (cmd === "desktop_coordinates_supported") return Promise.resolve(true);
      if (cmd !== "detached_window_frontmost") return Promise.resolve(null);
      // The backend's answer with the source on top: open only if it was named.
      return Promise.resolve(args?.coverSource === source ? "open" : "covered");
    });
    const { c, src } = await mountSeeded();
    source = src.label;
    const at = { cursorPhysX: 700, cursorPhysY: BAR_H + 200 };
    await act(async () => {
      listeners.get(DETACHED_DRAG_START)!({
        payload: { scope: "p", groupId: src.id, label: "c", ...at },
      });
    });
    await flush();
    await act(async () => {
      listeners.get(DETACHED_DRAG_END)!({ payload: { cancelled: false, ...at } });
    });
    await flush();

    expect(invoke).toHaveBeenCalledWith("detached_window_frontmost", {
      registryId: "main",
      coverSource: src.label,
    });
    expect(s().detachedGroupsByScope["p"].find((e) => e.id === src.id)).toBeUndefined();
    expect(allGroups(s().layout).flatMap((g) => g.tabKeys)).toContain(c.key);
  });
});
