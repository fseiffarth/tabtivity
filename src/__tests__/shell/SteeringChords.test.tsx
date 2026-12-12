/**
 * Chords while keyboard steering is on. Steering's keys are bare keys (or
 * Shift+key), so a chord with Ctrl, Alt or ⌘ is never one: Ctrl+P used to be
 * read as P and toggled the panels instead of printing. The print chord prints
 * the steered tab's viewer; any other chord goes to the window's chord
 * handlers, never into the terminal that still holds focus.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []) }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFullscreen: vi.fn().mockResolvedValue(false),
    setFullscreen: vi.fn(),
  }),
}));

import { useKeyboard } from "../../hooks/useKeyboard";
import { useKeyboardSteeringStore } from "../../stores/keyboardSteering";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore } from "../../stores/tabs";
import { useSettingsStore } from "../../stores/settings";
import type { TabEntry } from "../../stores/tabs/types";
import { forgetRegionCursors } from "../../lib/shortcuts/steeringRegion";

const togglePanels = vi.fn();
const sidePanel = vi.fn();
const toggleSidePanel = vi.fn();

function Keyboard() {
  useKeyboard({ onTogglePanels: togglePanels, onSidePanel: sidePanel, onToggleSidePanel: toggleSidePanel });
  return null;
}

const tab = (key: string, label: string): TabEntry => ({ key, label, cmd: "", cwd: "/p", kind: "shell", scope: "p1" });

/** A key pressed in the focused element (the terminal, when there is one). */
function press(init: Partial<KeyboardEventInit> & { key: string }): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  const target = document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
  act(() => void target.dispatchEvent(e));
  return e;
}

const steering = () => useKeyboardSteeringStore.getState();

/** The active tab's pane: a viewer with its Print button. */
function viewerPane(key: string, onPrint: () => void) {
  const pane = document.createElement("div");
  pane.className = "center-pane";
  pane.dataset.scopeKey = "p1";
  pane.dataset.tabKey = key;
  pane.innerHTML = `<div class="file-viewer"><button class="file-viewer-print">Print</button></div>`;
  pane.querySelector("button")!.addEventListener("click", onPrint);
  document.body.appendChild(pane);
}

/** A terminal elsewhere still holding the caret, as one does under steering. */
function focusedTerminal(): HTMLTextAreaElement {
  const term = document.createElement("textarea");
  term.className = "xterm-helper-textarea";
  document.body.appendChild(term);
  term.focus();
  return term;
}

beforeEach(() => {
  const tabs = [tab("t1", "notes.pdf"), tab("t2", "shell")];
  useTabsStore.setState({
    scope: "p1",
    tabs,
    tabsByScope: { p1: tabs },
    layoutByScope: {},
    focusedGroupByScope: {},
    layout: null,
    focusedGroupId: null,
    activeKey: "t1",
    fullscreenGroupId: null,
  });
  useProjectsStore.setState({
    projects: [{ id: "p1", name: "Alpha", directory: "/p" } as never],
    activeId: "p1",
    loaded: true,
  });
  useSettingsStore.setState({ settings: null });
  steering().exit();
  forgetRegionCursors();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return { width: 10, height: 5, x: 0, y: 0, top: 0, left: 0, right: 10, bottom: 5, toJSON: () => ({}) };
  });
});

afterEach(() => {
  cleanup();
  steering().exit();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("chords while steering", () => {
  it("Ctrl+P prints the steered tab, not the panels toggle, and steering stays", () => {
    const print = vi.fn();
    viewerPane("t1", print);
    const term = focusedTerminal();
    const typed = vi.fn();
    term.addEventListener("keydown", typed);
    render(<Keyboard />);
    press({ key: " ", shiftKey: true });
    expect(steering().active).toBe(true);

    const e = press({ key: "p", ctrlKey: true });
    expect(print).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
    expect(togglePanels).not.toHaveBeenCalled();
    expect(typed).not.toHaveBeenCalledWith(expect.objectContaining({ ctrlKey: true }));
    expect(steering().active).toBe(true);

    // Bare P is still steering's panels key.
    press({ key: "p" });
    expect(togglePanels).toHaveBeenCalledTimes(1);
    expect(print).toHaveBeenCalledTimes(1);
  });

  it("Ctrl+P on a tab with nothing to print does nothing", () => {
    render(<Keyboard />);
    press({ key: " ", shiftKey: true });
    const e = press({ key: "p", ctrlKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(togglePanels).not.toHaveBeenCalled();
    expect(steering().active).toBe(true);
  });

  it("other chords reach the window's handlers, not steering's letters", () => {
    focusedTerminal();
    render(<Keyboard />);
    press({ key: " ", shiftKey: true });
    const heard: KeyboardEvent[] = [];
    const onWindow = (e: KeyboardEvent) => heard.push(e);
    window.addEventListener("keydown", onWindow);

    // Ctrl+F is no step right, Ctrl+B no side panel: the window gets them,
    // targeted at the window (no element), not the terminal.
    press({ key: "f", ctrlKey: true });
    press({ key: "b", ctrlKey: true });
    press({ key: "Tab", altKey: true });
    window.removeEventListener("keydown", onWindow);

    expect(useTabsStore.getState().activeKey).toBe("t1");
    expect(heard.map((e) => [e.key, !(e.target instanceof Node)])).toEqual([
      ["f", true],
      ["b", true],
      ["Tab", true],
    ]);
    // Ctrl+B is the app's side-panel chord, not steering's B (the side panel
    // region): it toggles the panel once, and steering stays on.
    expect(toggleSidePanel).toHaveBeenCalledTimes(1);
    expect(sidePanel).not.toHaveBeenCalled();
    expect(steering().active).toBe(true);
  });
});
