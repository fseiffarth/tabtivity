/**
 * The command palette: what it lists, in what order, and what a pick does. The
 * doors are the chord and the window event the menus fire (Quick open is the
 * palette on the `#` filter). It must leave Ctrl+K to a focused field or terminal.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(async (cmd: string) =>
    cmd === "list_project_paths" ? [{ path: "src/main.rs", is_dir: false }, { path: "src", is_dir: true }] : null,
  ),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("../../lib/shortcuts/tabJump", () => ({ jumpToTab: vi.fn() }));
vi.mock("../../components/embed/fileViewer/openLinked", () => ({
  openLinkedFile: vi.fn(),
  viewerForPath: () => "code",
}));

import { CommandPalette, OPEN_PALETTE_EVENT } from "../../components/layout/CommandPalette";
import { QuickOpen } from "../../components/files/QuickOpen";
import { openLinkedFile } from "../../components/embed/fileViewer/openLinked";
import { jumpToTab } from "../../lib/shortcuts/tabJump";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore } from "../../stores/tabs";
import { useBoxesStore } from "../../stores/boxes";
import { resetBoxSlice, useBoxSliceStore } from "../../stores/boxSlice";
import type { TabEntry } from "../../stores/tabs/types";
import { useSettingsStore } from "../../stores/settings";
import { useRootOverlayStore } from "../../stores/rootOverlay";
import type { Settings } from "../../types";

const tab = (key: string, label: string): TabEntry => ({ key, label, cmd: "", cwd: "/p", kind: "shell", scope: "p1" });

const openPalette = (detail?: { filter: string }) =>
  act(async () => {
    window.dispatchEvent(new CustomEvent(OPEN_PALETTE_EVENT, { detail }));
  });
const groups = () => [...document.querySelectorAll(".command-palette-group")].map((el) => el.textContent);
const rows = () => [...document.querySelectorAll(".command-palette-row")];
const type = (value: string) => fireEvent.change(screen.getByRole("textbox"), { target: { value } });

beforeEach(() => {
  resetBoxSlice();
  useBoxesStore.setState({ boxes: [], loaded: true });
  useProjectsStore.setState({
    projects: [{ id: "p1", name: "Alpha", directory: "/p" } as never, { id: "p2", name: "Beta", directory: "/q" } as never],
    activeId: "p1",
    loaded: true,
  });
  useTabsStore.setState({ scope: "p1", tabs: [tab("t1", "build log")], tabsByScope: { p1: [tab("t1", "build log")] } });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("CommandPalette", () => {
  it("lists its groups in order, with settings only once something is typed", async () => {
    render(<CommandPalette />);
    await openPalette();
    expect(groups()).toEqual(["Tabs", "Projects", "Files in Alpha", "Actions"]);
    type("theme");
    expect(groups()).toContain("Settings");
  });

  it("opens on the file filter as Quick open and lists files alone", async () => {
    render(<QuickOpen />);
    await openPalette({ filter: "#" });
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("#");
    expect(groups()).toEqual(["Files in Alpha"]);
    expect(rows().map((row) => row.textContent)).toEqual(["src/main.rs"]);
  });

  it("opens the file a filtered Enter lands on, and closes", async () => {
    render(<CommandPalette />);
    await openPalette({ filter: "#main" });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(openLinkedFile).toHaveBeenCalledWith(
      undefined,
      "/p",
      expect.objectContaining({ label: "main.rs" }),
    );
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("jumps to a tab across scopes", async () => {
    useTabsStore.setState({ tabsByScope: { p1: [tab("t1", "build log")], p2: [tab("t2", "deploy log")] } });
    render(<CommandPalette />);
    await openPalette();
    type("deploy");
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(jumpToTab).toHaveBeenCalledWith("p2", "t2");
  });

  it("shows an action's live chord from the shortcut table", async () => {
    render(<CommandPalette />);
    await openPalette();
    type("close tab");
    const row = rows().find((el) => el.textContent?.includes("Close"));
    expect(row?.querySelector("kbd")?.textContent).toMatch(/W$/i);
  });

  it("offers Open / close Tabby only while its experiment is on", async () => {
    const before = useSettingsStore.getState().settings;
    try {
      useSettingsStore.setState({ settings: { assistant: false, experimental_explicit: true } as Settings });
      const view = render(<CommandPalette />);
      await openPalette();
      type("Tabby");
      expect(rows().some((el) => el.textContent?.includes("Open / close Tabby"))).toBe(false);
      view.unmount();

      useSettingsStore.setState({ settings: { assistant: true, experimental_explicit: true } as Settings });
      render(<CommandPalette />);
      await openPalette();
      type("Tabby");
      const row = rows().find((el) => el.textContent?.includes("Open / close Tabby"));
      expect(row?.querySelector("kbd")?.textContent).toMatch(/Y$/i);
    } finally {
      useSettingsStore.setState({ settings: before });
    }
  });

  it("opens a console view by name once something is typed, and hides a gated one", async () => {
    const before = useSettingsStore.getState().settings;
    try {
      useSettingsStore.setState({ settings: { machines_enabled: false } as Settings });
      render(<CommandPalette />);
      await openPalette();
      expect(rows().some((el) => el.textContent?.includes("Open the Agents view"))).toBe(false);
      type("machines");
      expect(rows().some((el) => el.textContent?.includes("Open the Machines view"))).toBe(false);
      type("cockpit");
      expect(rows().some((el) => el.textContent?.startsWith("Open the Inbox view"))).toBe(true);
      type("agents view");
      const row = rows().find((el) => el.textContent?.includes("Open the Agents view"));
      expect(row).toBeDefined();
      fireEvent.mouseDown(row!);
      expect(useRootOverlayStore.getState()).toMatchObject({ open: true, view: "agents" });
    } finally {
      useRootOverlayStore.getState().close();
      useSettingsStore.setState({ settings: before });
    }
  });

  it("offers the other interface and Settings as actions", async () => {
    const updateSettings = vi.fn<(patch: Partial<Settings>) => Promise<void>>(async () => {});
    const before = useSettingsStore.getState();
    const opened = vi.fn();
    window.addEventListener("app:open-settings", opened);
    try {
      useSettingsStore.setState({ settings: { ui_style: "classic" } as Settings, updateSettings });
      render(<CommandPalette />);
      await openPalette();
      type("lantern");
      fireEvent.mouseDown(rows().find((el) => el.textContent?.includes("Switch to the Lantern interface"))!);
      expect(updateSettings).toHaveBeenCalledWith({ ui_style: "lantern" });
      await openPalette();
      type("settings");
      fireEvent.mouseDown(rows().find((el) => el.textContent === "Settings")!);
      expect((opened.mock.calls[0][0] as CustomEvent).detail).toBe("main");
    } finally {
      window.removeEventListener("app:open-settings", opened);
      useSettingsStore.setState({ settings: before.settings, updateSettings: before.updateSettings });
    }
  });

  it("takes the chord from the page, and leaves it to a focused field", async () => {
    render(
      <>
        <CommandPalette />
        <textarea data-testid="field" />
      </>,
    );
    fireEvent.keyDown(screen.getByTestId("field"), { key: "k", ctrlKey: true });
    expect(document.querySelector(".command-palette")).toBeNull();
    await act(async () => {
      fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    });
    expect(document.querySelector(".command-palette")).toBeTruthy();
  });

  it("closes on Escape", async () => {
    render(<CommandPalette />);
    await openPalette();
    await act(async () => {
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(document.querySelector(".command-palette")).toBeNull();
  });

  it("in a popout lists that window's tabs alone and activates there", async () => {
    const activate = vi.fn();
    render(<CommandPalette local={{ tabs: [tab("t9", "popout shell")], scope: "p1", activate }} />);
    await openPalette();
    expect(groups()).toEqual(["Tabs"]);
    expect(invokeMock).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(activate).toHaveBeenCalledWith("t9");
  });
});

describe("CommandPalette tab search", () => {
  const labels = () => rows().map((row) => row.querySelector(".command-palette-label")?.textContent);

  it("narrows to tabs on @, the scope on screen first, past the usual six", async () => {
    const many = Array.from({ length: 8 }, (_, i) => tab(`q${i}`, `job ${i}`));
    useTabsStore.setState({ scope: "p2", tabs: [tab("t2", "deploy log")], tabsByScope: { p1: many, p2: [tab("t2", "deploy log")] } });
    render(<CommandPalette />);
    await openPalette({ filter: "@" });
    expect(groups()).toEqual(["Tabs"]);
    expect(labels()).toHaveLength(9);
    expect(labels()[0]).toBe("deploy log");
    expect((screen.getByRole("textbox") as HTMLInputElement).placeholder).toMatch(/tabs/i);
  });

  it("finds a tab by its project's name and jumps there", async () => {
    useTabsStore.setState({ tabsByScope: { p1: [tab("t1", "build log")], p2: [tab("t2", "shell")] } });
    render(<CommandPalette />);
    await openPalette({ filter: "@beta" });
    expect(labels()).toEqual(["shell"]);
    expect(rows()[0].querySelector(".command-palette-detail")?.textContent).toBe("Beta");
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(jumpToTab).toHaveBeenCalledWith("p2", "t2");
  });

  it("says so when no tab matches", async () => {
    render(<CommandPalette />);
    await openPalette({ filter: "@zzzz" });
    expect(rows()).toHaveLength(0);
    expect(screen.getByRole("status").textContent).toBe("No matching tabs");
  });

  it("opens on @ through its door", async () => {
    const { openTabSearch } = await import("../../lib/shortcuts/paletteEvent");
    render(<CommandPalette />);
    await act(async () => openTabSearch());
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("@");
  });

  it("in a popout narrows that window's tabs on @", async () => {
    const activate = vi.fn();
    const local = { tabs: [tab("t8", "notes"), tab("t9", "popout shell")], scope: "p1", activate };
    render(<CommandPalette local={local} />);
    await openPalette({ filter: "@pop" });
    expect(labels()).toEqual(["popout shell"]);
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(activate).toHaveBeenCalledWith("t9");
  });
});

describe("CommandPalette boxes", () => {
  const box = (id: string, name: string, members: string[], position = 1) => ({ id, name, member_ids: members, position });

  it("lists the boxes in a group of their own, after the projects", async () => {
    useBoxesStore.setState({ boxes: [box("b1", "Thesis", ["p1", "p2"]), box("b2", "Infra", ["p2"], 2)] });
    render(<CommandPalette />);
    await openPalette();
    expect(groups()).toEqual(["Tabs", "Projects", "Boxes", "Files in Alpha", "Actions"]);
    const boxRows = rows().filter((r) => r.querySelector(".box-swatch"));
    expect(boxRows.map((r) => r.querySelector(".command-palette-label")?.textContent)).toEqual(["Thesis", "Infra"]);
    expect(boxRows[0].querySelector(".command-palette-detail")?.textContent).toBe("Box · 2 members");
  });

  it("opens a box with Enter: slices the strip and enters its scope", async () => {
    const openBox = vi.fn().mockResolvedValue(undefined);
    useBoxesStore.setState({ boxes: [box("b1", "Thesis", ["p1"])], openBox });
    render(<CommandPalette />);
    await openPalette();
    type("thesis");
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    });
    expect(openBox).toHaveBeenCalledWith("b1");
    expect(useBoxSliceStore.getState().sliceBoxId).toBe("b1");
    expect(document.querySelector(".command-palette")).toBeNull();
  });

  it("offers New box… and asks for a name once picked", async () => {
    render(<CommandPalette />);
    await openPalette();
    type("new box");
    const row = rows().find((r) => r.textContent?.includes("New box…"));
    expect(row).toBeTruthy();
    await act(async () => {
      fireEvent.mouseDown(row as Element);
    });
    expect(document.querySelector(".command-palette")).toBeNull();
    // The name prompt outlives the palette and is pre-filled with the next free name.
    await vi.waitFor(() => expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("Box 1"));
  });

  it("offers Show all projects only while a box is sliced, and it leaves the box", async () => {
    useBoxesStore.setState({ boxes: [box("b1", "Thesis", ["p1"])] });
    render(<CommandPalette />);
    await openPalette();
    type("show all");
    expect(rows().some((r) => r.textContent?.includes("Show all projects"))).toBe(false);
    cleanup();

    useBoxSliceStore.setState({ sliceBoxId: "b1" });
    render(<CommandPalette />);
    await openPalette();
    type("show all");
    const row = rows().find((r) => r.textContent?.includes("Show all projects"));
    expect(row).toBeTruthy();
    await act(async () => {
      fireEvent.mouseDown(row as Element);
    });
    expect(useBoxSliceStore.getState().sliceBoxId).toBeNull();
  });

  it("toggles hide mode outside a slice, naming the switch's other state", async () => {
    const { settings: before, updateSettings: realUpdate } = useSettingsStore.getState();
    const updateSettings = vi.fn().mockResolvedValue(undefined);
    useSettingsStore.setState({ settings: {} as Settings, updateSettings });
    render(<CommandPalette />);
    await openPalette();
    type("other projects");
    const hide = rows().find((r) => r.textContent?.includes("Hide other projects"));
    expect(hide).toBeTruthy();
    await act(async () => {
      fireEvent.mouseDown(hide as Element);
    });
    expect(updateSettings).toHaveBeenLastCalledWith({ bar_solo: true });
    cleanup();

    useSettingsStore.setState({ settings: { bar_solo: true } as Settings, updateSettings });
    render(<CommandPalette />);
    await openPalette();
    type("other projects");
    expect(rows().some((r) => r.textContent?.includes("Show other projects"))).toBe(true);
    cleanup();

    useBoxesStore.setState({ boxes: [box("b1", "Thesis", ["p1"])] });
    useBoxSliceStore.setState({ sliceBoxId: "b1" });
    render(<CommandPalette />);
    await openPalette();
    type("other projects");
    expect(rows().some((r) => r.textContent?.includes("other projects"))).toBe(false);
    useSettingsStore.setState({ settings: before, updateSettings: realUpdate });
  });

  it("adds the current project to a box it is not in, once something is typed", async () => {
    const addToBox = vi.fn().mockResolvedValue(undefined);
    useBoxesStore.setState({ boxes: [box("b1", "Thesis", ["p2"]), box("b2", "Infra", ["p1"], 2)], addToBox });
    render(<CommandPalette />);
    await openPalette();
    // Blank: no per-box rows crowding the list.
    expect(rows().some((r) => r.textContent?.includes("Add Alpha to"))).toBe(false);
    type("add alpha");
    const adds = rows().filter((r) => r.textContent?.includes("Add Alpha to"));
    // Alpha is already in Infra: only Thesis is offered.
    expect(adds.map((r) => r.textContent)).toEqual(["Add Alpha to Thesis"]);
    await act(async () => {
      fireEvent.mouseDown(adds[0]);
    });
    expect(addToBox).toHaveBeenCalledWith("p1", "b1");
  });

  it("names the box on a box-scope tab row", async () => {
    useBoxesStore.setState({ boxes: [box("b1", "Thesis", ["p1"])] });
    useTabsStore.setState({
      tabsByScope: { p1: [tab("t1", "build log")], "box:b1": [{ ...tab("t3", "box shell"), scope: "box:b1" }] },
    });
    render(<CommandPalette />);
    await openPalette();
    type("box shell");
    const row = rows().find((r) => r.textContent?.includes("box shell"));
    expect(row?.querySelector(".command-palette-detail")?.textContent).toBe("Thesis");
  });
});
