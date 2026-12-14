import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClassicWorkspace, useWorkspaceLayout } from "../../components/layout/classicWorkspace";
import { PaneLayoutButton } from "../../components/tabs/PaneLayoutButton";
import { useKeyboard } from "../../hooks/useKeyboard";
import { terminalYieldsChord } from "../../lib/shortcuts/terminalTabChord";
import { useSettingsStore } from "../../stores/settings";
import { useTabsStore } from "../../stores/tabs";
import type { Settings } from "../../types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ isFullscreen: vi.fn().mockResolvedValue(false) }),
}));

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
    <ClassicWorkspace.Provider value={workspace}>
      <div className="center-panel" data-pane-focus={workspace?.groupId} data-compact={compact}>
        <PaneLayoutButton groupId={groupId} onSplit={() => useTabsStore.getState().splitWithNewTab(shell, groupId, "right")} />
        <textarea className="xterm-helper-textarea" />
      </div>
    </ClassicWorkspace.Provider>
  );
}

describe("Classic workspace", () => {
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

  it("ends focus after pane navigation and leaves Lantern controls alone", () => {
    useTabsStore.getState().splitWithNewTab(shell, groupId, "right");
    const other = useTabsStore.getState().focusedGroupId!;
    render(<Workspace groupId={groupId} />);
    choose("Focus pane");
    expect(screen.getByRole("button", { name: "Restore pane layout" })).toBeTruthy();
    act(() => useTabsStore.getState().focusGroup(other));
    expect(screen.getByRole("button", { name: "Pane layout" })).toBeTruthy();
    act(() => { useSettingsStore.setState({ settings: { ui_style: "lantern" } as Settings }); });
    expect(screen.queryByRole("button")).toBeNull();
  });
});
