import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PaneWorkspace, useWorkspaceLayout } from "../../components/layout/paneWorkspace";
import { LanternTide } from "../../components/lantern/LanternTide";
import { PaneLayoutButton } from "../../components/tabs/PaneLayoutButton";
import { useKeyboard } from "../../hooks/useKeyboard";
import { terminalYieldsChord } from "../../lib/shortcuts/terminalTabChord";
import { useActivityStore } from "../../stores/activity";
import { useBoxesStore } from "../../stores/boxes";
import { useProjectsStore } from "../../stores/projects";
import { useSettingsStore } from "../../stores/settings";
import { useTabsStore } from "../../stores/tabs";
import type { ProjectEntry, Settings } from "../../types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ isFullscreen: vi.fn().mockResolvedValue(false) }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));
vi.mock("../../components/cockpit/CockpitRoster", () => ({ jumpToRow: vi.fn() }));

const shell = { kind: "shell", label: "Shell", cmd: "bash", cwd: "/p" } as const;
const initialWidth = window.innerWidth;

function resize(width: number) {
  act(() => {
    window.innerWidth = width;
    window.dispatchEvent(new Event("resize"));
  });
}

function Workspace({ groupId }: { groupId: string }) {
  const scope = useTabsStore((s) => s.scope);
  const { workspace, compact, focusing } = useWorkspaceLayout(scope);
  useKeyboard({
    onTogglePanels: () => {},
    onExitPaneFocus: focusing ? () => workspace?.focus(null) : undefined,
  });
  return (
    <PaneWorkspace.Provider value={workspace}>
      <div className="center-panel" data-pane-focus={workspace?.groupId} data-compact={compact}>
        <PaneLayoutButton groupId={groupId} onSplit={() => useTabsStore.getState().splitWithNewTab(shell, groupId, "right")} />
        <textarea className="xterm-helper-textarea" />
      </div>
    </PaneWorkspace.Provider>
  );
}

describe("Pane workspace", () => {
  let groupId: string;
  beforeEach(() => {
    useSettingsStore.setState({ settings: null });
    useTabsStore.setState({
      scope: "p", tabsByScope: {}, layoutByScope: {}, focusedGroupByScope: {},
      layout: null, tabs: [], focusedGroupId: null, activeKey: null, fullscreenGroupId: null,
    });
    useTabsStore.getState().addTab(shell);
    groupId = useTabsStore.getState().focusedGroupId!;
  });
  afterEach(() => {
    cleanup();
    resize(initialWidth);
    useSettingsStore.setState({ settings: null });
  });

  function choose(action: string) {
    fireEvent.click(screen.getByRole("button", { name: "Pane layout" }));
    fireEvent.click(screen.getByText(action));
  }

  it("restores the same split after Escape and only borrows Escape from a focused terminal", () => {
    useTabsStore.getState().splitWithNewTab(shell, groupId, "right");
    const layout = useTabsStore.getState().layout;
    render(<Workspace groupId={groupId} />);
    const terminal = screen.getByRole("textbox");
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    Object.defineProperty(escape, "target", { value: terminal });
    expect(terminalYieldsChord(escape, null)).toBe(false);
    choose("Focus pane");
    expect(useTabsStore.getState().focusedGroupId).toBe(groupId);
    expect(terminalYieldsChord(escape, null)).toBe(true);
    fireEvent.keyDown(terminal, { key: "Escape" });
    expect(terminalYieldsChord(escape, null)).toBe(false);
    expect(useTabsStore.getState().layout).toBe(layout);
    expect(useTabsStore.getState().tabs).toHaveLength(2);
  });

  it("borrows the overlay on a narrow split without writing settings", () => {
    resize(850);
    const { container } = render(<Workspace groupId={groupId} />);
    const compact = () => container.querySelector(".center-panel")?.getAttribute("data-compact");
    expect(compact()).toBe("false");
    choose("Split with terminal");
    expect(compact()).toBe("true");
    resize(1100);
    expect(compact()).toBe("false");
    expect(useSettingsStore.getState().settings).toBeNull();
  });

  it("ends focus after pane navigation", () => {
    useTabsStore.getState().splitWithNewTab(shell, groupId, "right");
    const other = useTabsStore.getState().focusedGroupId!;
    render(<Workspace groupId={groupId} />);
    choose("Focus pane");
    expect(screen.getByRole("button", { name: "Restore pane layout" })).toBeTruthy();
    act(() => useTabsStore.getState().focusGroup(other));
    expect(screen.getByRole("button", { name: "Pane layout" })).toBeTruthy();
  });

  it("focuses and restores in Lantern without borrowing the overlay", () => {
    useSettingsStore.setState({ settings: { ui_style: "lantern" } as Settings });
    resize(850);
    const { container } = render(<Workspace groupId={groupId} />);
    const panel = () => container.querySelector(".center-panel")!;
    choose("Split with terminal");
    expect(useTabsStore.getState().tabs).toHaveLength(2);
    expect(panel().getAttribute("data-compact")).toBe("false");
    act(() => useTabsStore.getState().focusGroup(groupId));
    choose("Focus pane");
    expect(panel().getAttribute("data-pane-focus")).toBe(groupId);
    fireEvent.click(screen.getByRole("button", { name: "Restore pane layout" }));
    expect(panel().hasAttribute("data-pane-focus")).toBe(false);
    expect(useSettingsStore.getState().settings).toEqual({ ui_style: "lantern" });
  });

  it("leaves the Tide's Escape to the Tide", async () => {
    useSettingsStore.setState({ settings: { ui_style: "lantern" } as Settings, loaded: true });
    // A finished agent turn in another project gives the strip one event.
    useProjectsStore.setState({ projects: [{ id: "q", name: "Q", status: "active", position: 1, local_file: "/q/project.json" } as ProjectEntry] });
    useBoxesStore.setState({ boxes: [] });
    useTabsStore.setState((s) => ({ tabsByScope: { ...s.tabsByScope, q: [{ key: "a", label: "a", cmd: "claude", cwd: "/q", kind: "agent" }] } }));
    useActivityStore.setState({ busyByTab: {}, attentionByTab: {}, lastDoneByTab: { "q:a": Date.now() - 3_600_000 } });
    const { container } = render(<><Workspace groupId={groupId} /><LanternTide /></>);
    await act(async () => {});
    choose("Focus pane");
    const panel = container.querySelector(".center-panel")!;
    fireEvent.click(container.querySelector<HTMLButtonElement>(".ln-tide-chip[data-side='past']")!);
    const pill = container.querySelector<HTMLButtonElement>(".ln-tide-pill")!;
    expect(pill).toBeTruthy();
    fireEvent.keyDown(pill, { key: "Escape" });
    expect(container.querySelector(".ln-tide-pill")).toBeNull();
    expect(panel.getAttribute("data-pane-focus")).toBe(groupId);
    // With the strip at rest, the next Escape is the pane's again.
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(panel.hasAttribute("data-pane-focus")).toBe(false);
  });
});
