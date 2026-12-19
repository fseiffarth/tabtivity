/**
 * Keyboard steering as a hierarchy: projects → subwindows → tabs (↓ in, ↑ out,
 * E S D F doubling the arrows), opened on the tabs by Shift+Space and left by
 * Escape / Enter, the new-tab keys inside a pane, the status jumps, the per-level
 * legend table (`steeringKeysFor`) and the region cursor that walks the side
 * panel, the header apps and a pane's + menu.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFullscreen: vi.fn().mockResolvedValue(false),
    setFullscreen: vi.fn(),
  }),
}));
const jumps = vi.hoisted(() => [] as [string, string][]);
vi.mock("../../lib/shortcuts/tabJump", () => ({
  jumpToTab: (scope: string, key: string) => void jumps.push([scope, key]),
}));

import { useKeyboard } from "../../hooks/useKeyboard";
import { SteeringLegend } from "../../components/layout/SteeringLegend";
import { ContextMenuPortal } from "../../components/common/ContextMenuPortal";
import { AddTabMenuList, type AddMenuGroup } from "../../components/tabs/AddTabMenuList";
import { useKeyboardSteeringStore } from "../../stores/keyboardSteering";
import { allGroups, useTabsStore, type TabEntry } from "../../stores/tabs";
import { useSettingsStore } from "../../stores/settings";
import { useProjectsStore } from "../../stores/projects";
import { useActivityStore } from "../../stores/activity";
import {
  STEERING_KEYS,
  steeringKeysFor,
  steeringRowLabel,
  type SteeringLegendState,
} from "../../lib/shortcuts/shortcuts";
import {
  NEW_TAB_SHORTCUT_EVENT,
  NEW_TAB_SLOTS_EVENT,
  type NewTabShortcutDetail,
  type NewTabSlotsDetail,
} from "../../lib/shortcuts/newTabChord";
import { nextStatusTab, statusTabs } from "../../lib/shortcuts/statusJump";
import { STEERING_PROMPT_EVENT, type SteeringPromptDetail } from "../../lib/shortcuts/steeringAgent";
import { registerReaderComposer } from "../../lib/agents/readerSteering";
import {
  activateRegionCursor,
  clearRegionCursor,
  focusRegionSearch,
  regionSearchField,
  regionSearchToggle,
  stepSettingsPage,
  moveRegionCursor,
  moveRegionCursorByLine,
  placeRegionCursor,
  regionCursor,
  regionRoot,
  regionTargets,
} from "../../lib/shortcuts/steeringRegion";

function Harness() {
  useKeyboard({ onTogglePanels: () => {} });
  return null;
}

/** Steering listens on `document` in the capture phase, so the key has to
 *  travel through the document, not be dispatched on `window`. */
function press(init: Partial<KeyboardEventInit> & { key: string }) {
  act(() => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
  });
}

const steering = () => useKeyboardSteeringStore.getState();

function twoPanes() {
  const store = useTabsStore.getState();
  store.addTab({ label: "a1", cmd: "bash", cwd: "/p", kind: "shell" });
  store.addTab({ label: "a2", cmd: "bash", cwd: "/p", kind: "shell" });
  const b = store.addTab({ label: "b", cmd: "bash", cwd: "/p", kind: "shell" });
  const root = allGroups(useTabsStore.getState().layout)[0].id;
  useTabsStore.getState().splitWithTab(b.key, root, "right");
  const groups = allGroups(useTabsStore.getState().layout);
  const a = groups.find((g) => !g.tabKeys.includes(b.key))!;
  useTabsStore.getState().focusGroup(a.id);
  return { a: a.id, b: groups.find((g) => g.tabKeys.includes(b.key))!.id };
}

beforeEach(() => {
  useTabsStore.setState({
    scope: "p",
    tabsByScope: {},
    layoutByScope: {},
    focusedGroupByScope: {},
    tabs: [],
    layout: null,
    focusedGroupId: null,
    activeKey: null,
    fullscreenGroupId: null,
  });
  useSettingsStore.setState({ settings: null });
  useProjectsStore.setState({ projects: [] });
  useKeyboardSteeringStore.getState().exit();
  jumps.length = 0;
});

afterEach(() => {
  cleanup();
  clearRegionCursor();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("steering levels", () => {
  it("starts on the tabs, climbs to the projects and goes back down", () => {
    const { a, b } = twoPanes();
    render(<Harness />);
    press({ key: " ", shiftKey: true });
    expect(steering()).toMatchObject({ active: true, level: "tabs" });
    press({ key: "ArrowUp" });
    expect(steering().level).toBe("panes");
    press({ key: "ArrowUp" });
    expect(steering().level).toBe("projects");

    press({ key: "ArrowDown" });
    expect(steering().level).toBe("panes");
    // ←/→ walk the subwindows while there are two.
    press({ key: "ArrowRight" });
    expect(useTabsStore.getState().focusedGroupId).toBe(b);
    press({ key: "ArrowLeft" });
    expect(useTabsStore.getState().focusedGroupId).toBe(a);

    press({ key: "ArrowDown" });
    expect(steering().level).toBe("tabs");
    const group = allGroups(useTabsStore.getState().layout).find((g) => g.id === a)!;
    const before = group.activeKey;
    press({ key: "ArrowRight" });
    expect(useTabsStore.getState().activeKey).not.toBe(before);
    expect(useTabsStore.getState().focusedGroupId).toBe(a);
    press({ key: "Escape" });
    expect(steering().active).toBe(false);
  });

  it("skips the subwindow level both ways while there is one subwindow", () => {
    useTabsStore.getState().addTab({ label: "a1", cmd: "bash", cwd: "/p", kind: "shell" });
    render(<Harness />);
    press({ key: " ", shiftKey: true });
    press({ key: "ArrowUp" });
    expect(steering().level).toBe("projects");
    press({ key: "ArrowDown" });
    expect(steering().level).toBe("tabs");
  });

  it("E S D F steer like the arrows, and Escape leaves", () => {
    const { a, b } = twoPanes();
    render(<Harness />);
    press({ key: " ", shiftKey: true });
    const group = allGroups(useTabsStore.getState().layout).find((g) => g.id === a)!;
    const before = group.activeKey;
    press({ key: "f" });
    expect(useTabsStore.getState().activeKey).not.toBe(before);
    press({ key: "s" });
    expect(useTabsStore.getState().activeKey).toBe(before);
    press({ key: "e" });
    expect(steering().level).toBe("panes");
    press({ key: "f" });
    expect(useTabsStore.getState().focusedGroupId).toBe(b);
    press({ key: "d" });
    expect(steering().level).toBe("tabs");
    // Space is the prompt box now, and no agent tab is active: it stays on.
    press({ key: " " });
    expect(steering().active).toBe(true);
    press({ key: "Escape" });
    expect(steering().active).toBe(false);
  });

  it("Shift+←/→ on the tabs switches the subwindow and stays on the tabs", () => {
    const { a, b } = twoPanes();
    render(<Harness />);
    press({ key: " ", shiftKey: true });
    press({ key: "F", shiftKey: true });
    expect(useTabsStore.getState().focusedGroupId).toBe(b);
    expect(steering().level).toBe("tabs");
    press({ key: "ArrowLeft", shiftKey: true });
    expect(useTabsStore.getState().focusedGroupId).toBe(a);
    expect(steering().level).toBe("tabs");
  });

  it("←/→ on the tabs wrap inside the subwindow and never cross into another", () => {
    const { a, b } = twoPanes();
    const [a1, a2] = allGroups(useTabsStore.getState().layout).find((g) => g.id === a)!.tabKeys;
    const [b1] = allGroups(useTabsStore.getState().layout).find((g) => g.id === b)!.tabKeys;
    useTabsStore.getState().setGroupActive(a, a2);
    render(<Harness />);
    press({ key: " ", shiftKey: true });
    // Past the last tab: back to the first of the same subwindow.
    press({ key: "ArrowRight" });
    expect(useTabsStore.getState()).toMatchObject({ focusedGroupId: a, activeKey: a1 });
    expect(steering().level).toBe("tabs");
    press({ key: "s" });
    expect(useTabsStore.getState()).toMatchObject({ focusedGroupId: a, activeKey: a2 });
    // A one-tab subwindow stays put both ways.
    useTabsStore.getState().focusGroup(b);
    press({ key: "f" });
    expect(useTabsStore.getState()).toMatchObject({ focusedGroupId: b, activeKey: b1 });
    press({ key: "ArrowLeft" });
    expect(useTabsStore.getState()).toMatchObject({ focusedGroupId: b, activeKey: b1 });
  });

  it("Next tab (bound to Tab) steps the tabs on both levels, across the subwindows", () => {
    // Unbound by default — Tab is the Reader view cycle; bound, it still wins
    // over that (the earlier table row).
    useSettingsStore.setState({ settings: { steering_keys: { nextTab: ["Tab"] } } as never });
    const { a, b } = twoPanes();
    const [a1, a2] = allGroups(useTabsStore.getState().layout).find((g) => g.id === a)!.tabKeys;
    const [b1] = allGroups(useTabsStore.getState().layout).find((g) => g.id === b)!.tabKeys;
    useTabsStore.getState().setGroupActive(a, a1);
    render(<Harness />);
    press({ key: " ", shiftKey: true });
    press({ key: "Tab" });
    expect(useTabsStore.getState()).toMatchObject({ focusedGroupId: a, activeKey: a2 });
    press({ key: "Tab" });
    expect(useTabsStore.getState()).toMatchObject({ focusedGroupId: b, activeKey: b1 });
    expect(steering().level).toBe("tabs");
    // On the subwindow level Tab still steps tabs, where ←/→ walk subwindows.
    press({ key: "ArrowUp" });
    expect(steering().level).toBe("panes");
    press({ key: "Tab", shiftKey: true });
    expect(useTabsStore.getState()).toMatchObject({ focusedGroupId: a, activeKey: a2 });
    expect(steering().level).toBe("panes");
  });

  it("carries a fullscreen subwindow along when the focus moves", () => {
    const { a, b } = twoPanes();
    useTabsStore.getState().toggleFullscreen(a);
    render(<Harness />);
    press({ key: " ", shiftKey: true });
    press({ key: "ArrowUp" });
    press({ key: "ArrowRight" });
    expect(useTabsStore.getState().focusedGroupId).toBe(b);
    expect(useTabsStore.getState().fullscreenGroupId).toBe(b);
  });

  it("leaves Shift+Space to the text in the middle of a typing burst", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(10_000);
      render(<Harness />);
      press({ key: "I", shiftKey: true });
      press({ key: " ", shiftKey: true });
      expect(steering().active).toBe(false);
      vi.setSystemTime(11_000);
      press({ key: " ", shiftKey: true });
      expect(steering().active).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("steps the tabs straight away when there is only one subwindow", () => {
    const store = useTabsStore.getState();
    store.addTab({ label: "t1", cmd: "bash", cwd: "/p", kind: "shell" });
    store.addTab({ label: "t2", cmd: "bash", cwd: "/p", kind: "shell" });
    render(<Harness />);
    press({ key: " ", shiftKey: true });
    const start = useTabsStore.getState().activeKey;
    press({ key: "ArrowRight" });
    expect(useTabsStore.getState().activeKey).not.toBe(start);
    // Up skips a panes level that would only step the same tabs.
    press({ key: "ArrowUp" });
    expect(steering().level).toBe("projects");
  });

  it("opens new tabs in the focused pane by type and stays in steering", () => {
    twoPanes();
    render(<Harness />);
    const requests: NewTabShortcutDetail[] = [];
    const onRequest = (e: Event) => {
      requests.push((e as CustomEvent<NewTabShortcutDetail>).detail);
      e.preventDefault();
    };
    window.addEventListener(NEW_TAB_SHORTCUT_EVENT, onRequest);
    try {
      press({ key: " ", shiftKey: true });
      press({ key: "n" });
      expect(requests[requests.length - 1]?.request).toEqual({ kind: "shell" });
      expect(steering().active).toBe(true);
      press({ key: "o" });
      expect(requests[requests.length - 1]?.request).toEqual({ kind: "monitor" });
      expect(steering().active).toBe(true);

      press({ key: "2" });
      expect(requests[requests.length - 1]?.request).toEqual({ kind: "agent", slot: 1 });
      expect(steering().active).toBe(true);

      press({ key: "+" });
      expect(requests[requests.length - 1]?.request).toEqual({ kind: "menu" });
      expect(steering()).toMatchObject({ active: true, level: "region", region: "addTab" });
    } finally {
      window.removeEventListener(NEW_TAB_SHORTCUT_EVENT, onRequest);
    }
  });

  it("an agent number opens the new agent tab with its prompt: the Chat composer, else the box", async () => {
    twoPanes();
    render(<Harness />);
    // The pane answers an agent number with an agent tab, made active.
    const onRequest = (e: Event) => {
      const { request } = (e as CustomEvent<NewTabShortcutDetail>).detail;
      if (request.kind !== "agent") return;
      e.preventDefault();
      useTabsStore.getState().addTab({ label: "claude", cmd: "claude", cwd: "/p", kind: "agent" });
    };
    const prompts: SteeringPromptDetail[] = [];
    const onPrompt = (e: Event) => {
      const detail = (e as CustomEvent<SteeringPromptDetail>).detail;
      prompts.push(detail);
      detail.handled = true;
    };
    window.addEventListener(NEW_TAB_SHORTCUT_EVENT, onRequest);
    window.addEventListener(STEERING_PROMPT_EVENT, onPrompt);
    const unregister: (() => void)[] = [];
    try {
      press({ key: " ", shiftKey: true });
      // The pane's Chat composer shows as soon as the tab is up: it takes the prompt.
      const composer = vi.fn(() => true);
      let shown = false;
      unregister.push(
        useTabsStore.subscribe((s) => {
          const tab = s.tabs.find((t) => t.kind === "agent");
          if (!tab || shown) return;
          shown = true;
          unregister.push(registerReaderComposer(`p:${tab.key}`, composer));
        }),
      );
      press({ key: "1" });
      await waitFor(() => expect(composer).toHaveBeenCalledWith("tabs", undefined));
      expect(steering()).toMatchObject({ active: false, handedTo: "prompt" });
      expect(prompts).toHaveLength(0);
      for (const off of unregister.splice(0)) off();

      // No composer (Terminal view): the prompt box, a second later.
      act(() => useKeyboardSteeringStore.getState().resume());
      press({ key: "2" });
      const fresh = useTabsStore.getState().tabs.filter((t) => t.kind === "agent").pop()!;
      expect(steering().active).toBe(true);
      await waitFor(() => expect(prompts.map((p) => p.tab.key)).toEqual([fresh.key]), { timeout: 2500 });
      expect(steering()).toMatchObject({ active: false, handedTo: "prompt" });

      // A key pressed before the prompt opened keeps steering.
      act(() => useKeyboardSteeringStore.getState().resume());
      press({ key: "3" });
      press({ key: "ArrowLeft" });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 1300));
      });
      expect(prompts).toHaveLength(1);
      expect(steering().active).toBe(true);
    } finally {
      for (const off of unregister) off();
      window.removeEventListener(NEW_TAB_SHORTCUT_EVENT, onRequest);
      window.removeEventListener(STEERING_PROMPT_EVENT, onPrompt);
    }
  });

  it("steers into nested New Tab flyouts and returns to each opener on Escape", async () => {
    twoPanes();
    // jsdom has no layout. Give the menu, flyouts and buttons visible bounds.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 100,
      height: 20,
      top: 0,
      left: 0,
      right: 100,
      bottom: 20,
    } as DOMRect);

    const pick = vi.fn();

    function NewTabMenuFixture() {
      const [open, setOpen] = useState(false);
      useEffect(() => {
        const onRequest = (event: Event) => {
          const { request } = (event as CustomEvent<NewTabShortcutDetail>).detail;
          if (request.kind !== "menu") return;
          event.preventDefault();
          setOpen((shown) => !shown);
        };
        window.addEventListener(NEW_TAB_SHORTCUT_EVENT, onRequest);
        return () => window.removeEventListener(NEW_TAB_SHORTCUT_EVENT, onRequest);
      }, []);

      const entry = (key: string, label: string) => ({
        key,
        label,
        color: "#fff",
        onPick: () => {
          pick(key);
          setOpen(false);
        },
      });
      const quick = entry("claude", "Claude");
      const groups: AddMenuGroup[] = [{
        label: "Agents",
        compactEntries: [quick],
        moreLabel: "More agents",
        entries: [
          quick,
          {
            ...entry("gemini", "Gemini"),
            machineTitle: "Choose Gemini machine",
            machineEntries: [entry("local", "Local mirror"), entry("primary", "Primary host")],
          },
          entry("codex", "Codex"),
        ],
      }];
      return open && (
        <ContextMenuPortal x={0} y={0} className="tab-new-menu tab-add-menu" onClose={() => setOpen(false)}>
          <AddTabMenuList groups={groups} />
        </ContextMenuPortal>
      );
    }

    render(<><Harness /><NewTabMenuFixture /></>);
    const button = (name: string | RegExp) => screen.getByRole("button", { name });
    press({ key: " ", shiftKey: true });
    const openMore = async () => {
      press({ key: "+" });
      await waitFor(() => expect(regionCursor()).toBe(screen.getByRole("textbox")));
      press({ key: "ArrowDown" });
      expect(regionCursor()).toBe(button("Claude"));
      press({ key: "d" });
      const more = button(/More agents/);
      expect(regionCursor()).toBe(more);
      press({ key: "Enter" });
      await waitFor(() => expect(regionCursor()).toBe(button("Gemini")));
      return more;
    };
    const openMachines = async () => {
      press({ key: "d" });
      const machine = button("Choose Gemini machine");
      expect(regionCursor()).toBe(machine);
      press({ key: "Enter" });
      await waitFor(() => expect(regionCursor()).toBe(button("Local mirror")));
      return machine;
    };

    const more = await openMore();

    // Going up from the first item wraps inside the More agents flyout.
    press({ key: "ArrowUp" });
    expect(regionCursor()).toBe(button("Codex"));
    press({ key: "d" });
    expect(regionCursor()).toBe(button("Gemini"));
    const machine = await openMachines();
    press({ key: "e" });
    expect(regionCursor()).toBe(button("Primary host"));
    press({ key: "ArrowDown" });
    expect(regionCursor()).toBe(button("Local mirror"));

    press({ key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Local mirror" })).toBeNull();
      expect(regionCursor()).toBe(machine);
    });
    press({ key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Gemini" })).toBeNull();
      expect(regionCursor()).toBe(more);
    });
    press({ key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /More agents/ })).toBeNull();
      expect(steering()).toMatchObject({ active: true, level: "tabs" });
    });
    expect(pick).not.toHaveBeenCalled();

    await openMore();
    await openMachines();
    press({ key: "d" });
    expect(regionCursor()).toBe(button("Primary host"));
    press({ key: "Enter" });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /More agents/ })).toBeNull();
      expect(steering().active).toBe(false);
    });
    expect(pick).toHaveBeenCalledExactlyOnceWith("primary");
  });

  it("acts on the user's steering keys, not the defaults they replaced", () => {
    const { a } = twoPanes();
    useSettingsStore.setState({
      settings: {
        steering_keys: { newShell: ["y"], right: ["l"], exit: ["Enter"], work: [] },
        keyboard_shortcuts: { steeringMode: { key: "k", ctrl: true } },
      },
    } as never);
    render(<Harness />);
    const requests: NewTabShortcutDetail[] = [];
    const onRequest = (e: Event) => {
      requests.push((e as CustomEvent<NewTabShortcutDetail>).detail);
      e.preventDefault();
    };
    window.addEventListener(NEW_TAB_SHORTCUT_EVENT, onRequest);
    try {
      // The rebound chord enters; the old Shift+Space no longer does.
      press({ key: " ", shiftKey: true });
      expect(steering().active).toBe(false);
      press({ key: "k", ctrlKey: true });
      expect(steering().active).toBe(true);

      // F lost its "right"; L has it. N does nothing any more, Y opens a shell.
      const group = allGroups(useTabsStore.getState().layout).find((g) => g.id === a)!;
      const before = group.activeKey;
      press({ key: "f" });
      expect(useTabsStore.getState().activeKey).toBe(before);
      press({ key: "l" });
      expect(useTabsStore.getState().activeKey).not.toBe(before);
      press({ key: "n" });
      expect(requests).toHaveLength(0);
      expect(steering().active).toBe(true);

      // Escape is unbound now (Space prompts, and no agent is here); Enter leaves.
      press({ key: " " });
      press({ key: "Escape" });
      expect(steering().active).toBe(true);
      press({ key: "Enter" });
      expect(steering().active).toBe(false);

      press({ key: "k", ctrlKey: true });
      press({ key: "y" });
      expect(requests[requests.length - 1]?.request).toEqual({ kind: "shell" });
    } finally {
      window.removeEventListener(NEW_TAB_SHORTCUT_EVENT, onRequest);
    }
  });

  it("digits on the project level jump stations and land on its tabs", () => {
    render(<Harness />);
    const setActive = vi.fn().mockResolvedValue(undefined);
    useProjectsStore.setState({
      activeId: null,
      setActive,
      projects: [{ id: "x", name: "x", status: "active", position: 0, local_file: "/x/project.json" }],
    });
    press({ key: " ", shiftKey: true });
    press({ key: "ArrowUp" });
    press({ key: "2" });
    expect(setActive).toHaveBeenCalledWith("x");
    expect(steering()).toMatchObject({ active: true, level: "tabs" });
  });

  it("←/→ on the project level switch and land on the tabs; ↑ goes back out", () => {
    render(<Harness />);
    const setActive = vi.fn().mockResolvedValue(undefined);
    useProjectsStore.setState({
      activeId: null,
      setActive,
      projects: [{ id: "x", name: "x", status: "active", position: 0, local_file: "/x/project.json" }],
    });
    press({ key: " ", shiftKey: true });
    press({ key: "ArrowUp" });
    expect(steering().level).toBe("projects");
    press({ key: "ArrowRight" });
    expect(setActive).toHaveBeenCalledWith("x");
    expect(steering()).toMatchObject({ active: true, level: "tabs" });
    press({ key: "ArrowUp" });
    expect(steering().level).toBe("projects");
  });

  it("←/→ with no other project to switch to stay on the project level", () => {
    render(<Harness />);
    const setActive = vi.fn().mockResolvedValue(undefined);
    useProjectsStore.setState({ activeId: null, setActive, projects: [] });
    press({ key: " ", shiftKey: true });
    press({ key: "ArrowUp" });
    press({ key: "ArrowRight" });
    expect(setActive).not.toHaveBeenCalled();
    expect(steering().level).toBe("projects");
  });

  it("Q / R / X jump to the next tab in that state and land on the tab level", () => {
    const store = useTabsStore.getState();
    const t1 = store.addTab({ label: "t1", cmd: "claude", cwd: "/p", kind: "agent" });
    const t2 = store.addTab({ label: "t2", cmd: "claude", cwd: "/p", kind: "agent" });
    useActivityStore.setState({
      attentionByTab: { [`p:${t1.key}`]: "decision", [`p:${t2.key}`]: "done" },
      busyByTab: {},
    });
    render(<Harness />);
    press({ key: " ", shiftKey: true });
    press({ key: "x" });
    expect(jumps).toEqual([["p", t2.key]]);
    expect(steering().level).toBe("tabs");
    press({ key: "q" });
    expect(jumps[jumps.length - 1]).toEqual(["p", t1.key]);
    // Nothing is working: the key does nothing.
    press({ key: "r" });
    expect(jumps).toHaveLength(2);
  });

  it("marks the current level on <html> for the stylesheet, and clears it on exit", () => {
    const root = document.documentElement;
    render(<SteeringLegend />);
    expect(root.dataset.steer).toBeUndefined();
    act(() => steering().enter());
    expect(root.dataset.steer).toBe("tabs");
    act(() => steering().setLevel("projects"));
    expect(root.dataset.steer).toBe("projects");
    act(() => steering().setLevel("tabs"));
    expect(root.dataset.steer).toBe("tabs");
    act(() => steering().enterRegion("side"));
    expect(root.dataset).toMatchObject({ steer: "region", steerRegion: "side" });
    act(() => steering().leaveRegion());
    expect(root.dataset.steerRegion).toBeUndefined();
    act(() => steering().exit());
    expect(root.dataset.steer).toBeUndefined();
  });

  it("leaves the side panel on the key that opened it, as on Escape", () => {
    twoPanes();
    const onSidePanel = vi.fn((open: boolean) => {
      document.querySelector(".side-panel")?.remove();
      if (open) document.body.insertAdjacentHTML("beforeend", `<div class="side-panel open"><button>x</button></div>`);
    });
    function SideHarness() {
      useKeyboard({ onTogglePanels: () => {}, onSidePanel });
      return null;
    }
    render(<SideHarness />);
    press({ key: " ", shiftKey: true });
    press({ key: "b" });
    expect(steering()).toMatchObject({ level: "region", region: "side" });
    expect(onSidePanel).toHaveBeenLastCalledWith(true);
    press({ key: "b" });
    expect(steering()).toMatchObject({ active: true, level: "tabs" });
    expect(onSidePanel).toHaveBeenLastCalledWith(false);
    // Escape still does the same.
    press({ key: "b" });
    press({ key: "Escape" });
    expect(steering()).toMatchObject({ active: true, level: "tabs" });
    expect(document.querySelector(".side-panel.open")).toBeNull();
  });

  it("shows the pane's agent digits as one 1–N CLIs entry, names on hover", () => {
    twoPanes();
    const answer = (e: Event) => {
      (e as CustomEvent<NewTabSlotsDetail>).detail.labels = ["Claude", "Codex", "Gemini", null];
    };
    window.addEventListener(NEW_TAB_SLOTS_EVENT, answer);
    try {
      render(<SteeringLegend />);
      act(() => steering().enter());
      const items = [...document.querySelectorAll(".steering-bar-item")];
      const clis = items.find((el) => el.textContent?.includes("CLIs"));
      expect(clis?.querySelector(".steering-cap")?.textContent).toBe("1–3");
      expect(clis?.getAttribute("title")).toBe("1 Claude · 2 Codex · 3 Gemini");
      expect(items.some((el) => el.textContent?.includes("Codex"))).toBe(false);
    } finally {
      window.removeEventListener(NEW_TAB_SLOTS_EVENT, answer);
    }
  });

  it("hides the mouse pointer until the mouse really moves, and again on the next key", () => {
    const root = document.documentElement;
    const move = (x: number, y: number) =>
      act(() => {
        window.dispatchEvent(new MouseEvent("mousemove", { screenX: x, screenY: y }));
      });
    render(<SteeringLegend />);
    expect(root.dataset.steerPointer).toBeUndefined();
    act(() => steering().enter());
    expect(root.dataset.steerPointer).toBe("hidden");
    // A still pointer (layout changed under it) keeps it hidden.
    move(100, 100);
    move(100, 100);
    expect(root.dataset.steerPointer).toBe("hidden");
    move(140, 100);
    expect(root.dataset.steerPointer).toBeUndefined();
    press({ key: "ArrowRight" });
    expect(root.dataset.steerPointer).toBe("hidden");
    act(() => steering().exit());
    expect(root.dataset.steerPointer).toBeUndefined();
  });
});

describe("status walk", () => {
  const tab = (key: string, kind: TabEntry["kind"] = "agent") => ({ key, kind }) as TabEntry;

  it("orders by station ring, then any other scope, then strip order, and wraps", () => {
    useProjectsStore.setState({
      projects: [{ id: "p", name: "p", status: "active", position: 0, local_file: "/p/project.json" }],
    });
    const tabsByScope = { "box:1": [tab("z")], p: [tab("b"), tab("a")], root: [tab("r")] };
    const attention = { "p:a": "done", "p:b": "done", "box:1:z": "done", "root:r": "done" } as const;
    const list = statusTabs("done", {}, { ...attention }, tabsByScope);
    expect(list.map((t) => `${t.scope}:${t.key}`)).toEqual(["root:r", "p:b", "p:a", "box:1:z"]);
    expect(nextStatusTab(list, { scope: "box:1", key: "z" }, 1)).toEqual({ scope: "root", key: "r" });
    expect(nextStatusTab(list, null, -1)).toEqual({ scope: "box:1", key: "z" });
    expect(nextStatusTab([], null, 1)).toBeNull();
  });

  it("counts only terminal tabs as working", () => {
    const list = statusTabs("working", { "p:a": true, "p:v": true }, {}, { p: [tab("a"), tab("v", "embed")] });
    expect(list).toEqual([{ scope: "p", key: "a" }]);
  });
});

describe("legend table", () => {
  const base: SteeringLegendState = {
    level: "projects",
    sideRegion: false,
    multiPane: false,
    apps: { mail: false, calendar: false, todo: false },
    statusCounts: { decision: 0, working: 0, done: 0 },
  };
  const labels = (s: Partial<SteeringLegendState>) =>
    steeringKeysFor({ ...base, ...s }).map((k) => k.labelKey);

  it("lists a header app only while it is switched on", () => {
    expect(labels({})).not.toContain("steering.mail.label");
    expect(labels({ apps: { mail: true, calendar: false, todo: false } })).toContain("steering.mail.label");
  });

  it("lists next tab on both pane levels, unbound until the user gives it a key", () => {
    expect(labels({ level: "panes", multiPane: true })).toContain("steering.tabKey.label");
    expect(labels({ level: "tabs" })).toContain("steering.tabKey.label");
    expect(labels({ level: "projects" })).not.toContain("steering.tabKey.label");
    const row = steeringKeysFor({ ...base, level: "tabs" }).find((k) => k.labelKey === "steering.tabKey.label")!;
    // Tab is the Reader view cycle by default.
    expect(steeringRowLabel(row, null)).toBe("—");
    expect(steeringRowLabel(row, { nextTab: ["Tab"] })).toBe("Tab");
  });

  it("names what ←/→ do on the panes level", () => {
    expect(labels({ level: "panes", multiPane: true })).toContain("steering.focus.label");
    expect(labels({ level: "panes", multiPane: true })).not.toContain("steering.tabs.label");
    expect(labels({ level: "panes" })).toContain("steering.tabs.label");
    expect(labels({ level: "tabs", multiPane: true })).toContain("steering.tabs.label");
  });

  it("says where ↑ goes from the tabs, and offers Shift+←/→ there with two subwindows", () => {
    const multi = labels({ level: "tabs", multiPane: true });
    expect(multi).toEqual(expect.arrayContaining(["steering.upPanes.label", "steering.focusShift.label"]));
    expect(multi).not.toContain("steering.up.label");
    const single = labels({ level: "tabs" });
    expect(single).toContain("steering.up.label");
    expect(single).not.toContain("steering.upPanes.label");
    expect(single).not.toContain("steering.focusShift.label");
    expect(labels({ level: "panes", multiPane: true })).toContain("steering.up.label");
    const shiftRow = steeringKeysFor({ ...base, level: "tabs", multiPane: true }).find(
      (k) => k.labelKey === "steering.focusShift.label",
    )!;
    expect(steeringRowLabel(shiftRow, null)).toBe("Shift+S F / ← →");
  });

  it("shows the new-tab keys inside a pane and the status jumps only when something is in that state", () => {
    expect(labels({ level: "panes" })).toEqual(
      expect.arrayContaining(["steering.newShell.label", "steering.newAgent.label", "steering.newTabMenu.label"]),
    );
    expect(labels({})).not.toContain("steering.nextDone.label");
    expect(labels({ statusCounts: { decision: 0, working: 0, done: 2 } })).toContain("steering.nextDone.label");
  });

  it("lists the side panel's row keys and view numbers only while the cursor is in it", () => {
    expect(labels({ level: "region", sideRegion: true })).toEqual(
      expect.arrayContaining(["steering.sideParent.label", "steering.sideEnter.label", "steering.sideViewJump.label"]),
    );
    expect(labels({ level: "region", sideRegion: true })).not.toContain("steering.sideView.label");
    expect(labels({ level: "region" })).not.toContain("steering.sideParent.label");
    expect(labels({ level: "region" })).not.toContain("steering.sideEnter.label");
    expect(labels({ level: "region" })).not.toContain("steering.sideViewJump.label");
  });

  it("never lists the same key twice on one level", () => {
    const states: Partial<SteeringLegendState>[] = [
      { level: "projects", apps: { mail: true, calendar: true, todo: true } },
      { level: "panes", multiPane: true },
      { level: "panes" },
      { level: "tabs" },
      { level: "tabs", multiPane: true },
      { level: "region", sideRegion: true },
    ];
    for (const s of states) {
      const keys = steeringKeysFor({ ...base, ...s, statusCounts: { decision: 1, working: 1, done: 1 } }).map(
        (k) => steeringRowLabel(k, null),
      );
      expect(new Set(keys).size, JSON.stringify(s)).toBe(keys.length);
    }
    expect(STEERING_KEYS.every((k) => k.levels.length > 0)).toBe(true);
  });
});

describe("region cursor", () => {
  function surface() {
    document.body.innerHTML = `
      <div id="root">
        <button id="b1">one</button>
        <div id="row" style="cursor: pointer"><span id="label" style="cursor: pointer">row</span></div>
        <input id="field" type="text" />
        <button id="gone" hidden>hidden</button>
      </div>`;
    // jsdom lays nothing out; give every element a box.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 10,
      height: 10,
    } as DOMRect);
    return document.getElementById("root")!;
  }

  it("/ hands the surface's text field the caret, and only on request", () => {
    const root = surface();
    placeRegionCursor(root);
    expect(document.activeElement?.id).not.toBe("field");
    expect(focusRegionSearch(root)).toBe(true);
    expect(document.activeElement?.id).toBe("field");
    expect(regionCursor()).toBeNull();
    document.getElementById("field")!.remove();
    expect(focusRegionSearch(root)).toBe(false);
  });

  it("/ never picks a dropdown, prefers the marked search, and waits for a folded one", () => {
    const root = surface();
    root.insertAdjacentHTML("afterbegin", `<select id="filter"><option>a</option></select>`);
    expect(regionSearchField(root)?.id).toBe("field");
    root.insertAdjacentHTML("beforeend", `<input id="find" type="search" data-steering-search />`);
    expect(regionSearchField(root)?.id).toBe("find");
    // Folded away behind its toggle: no other box (a commit message) stands in.
    document.getElementById("find")!.remove();
    root.insertAdjacentHTML("beforeend", `<button id="toggle" data-steering-search-toggle aria-expanded="false">s</button>`);
    expect(regionSearchField(root)).toBeNull();
    expect(regionSearchToggle(root)?.id).toBe("toggle");
  });

  it("←/→ step through settings' search results from the one opened, never onto a copy-link button", () => {
    surface();
    document.body.insertAdjacentHTML("beforeend", `
      <div class="settings-dialog"><nav class="settings-navigation-links">
        <div><button id="r1">one</button><button id="c1" class="settings-navigation-copy">link</button></div>
        <div><button id="r2" aria-current="location">two</button><button id="c2" class="settings-navigation-copy">link</button></div>
        <div><button id="r3">three</button><button id="c3" class="settings-navigation-copy">link</button></div>
      </nav></div>`);
    const clicked: string[] = [];
    document.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => clicked.push(b.id)));
    expect(stepSettingsPage(1)).toBe(true);
    expect(stepSettingsPage(-1)).toBe(true);
    expect(clicked).toEqual(["r3", "r1"]);
  });

  it("finds controls and clickable rows once, skipping what is hidden", () => {
    const root = surface();
    expect(regionTargets(root).map((el) => el.id)).toEqual(["b1", "row", "field"]);
  });

  it("walks the top bar and the bottom status bar as one header region, and nothing between", () => {
    document.body.innerHTML = `
      <div class="app-shell">
        <header class="app-header"><button id="box">box</button><button class="project-pill" id="pill">p</button></header>
        <div class="app-body"><button id="inside">pane</button></div>
        <footer class="app-statusbar"><button id="mail">mail</button><button id="gear">gear</button></footer>
      </div>`;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 10, height: 10 } as DOMRect);
    const root = regionRoot("header")!;
    expect(regionTargets(root).map((el) => el.id)).toEqual(["box", "mail", "gear"]);
    // A cursor left in the workspace is not one in the bars.
    clearRegionCursor();
    expect(placeRegionCursor(root)).toBe(true);
    expect(regionCursor()?.id).toBe("box");
    moveRegionCursor(root, -1);
    expect(regionCursor()?.id).toBe("gear");
  });

  it("walks with wrapping, presses a button, and hands a text field the caret", () => {
    const root = surface();
    const clicked = vi.fn();
    document.getElementById("row")!.addEventListener("click", clicked);
    expect(placeRegionCursor(root)).toBe(true);
    expect(regionCursor()?.id).toBe("b1");
    moveRegionCursor(root, -1);
    expect(regionCursor()?.id).toBe("field");
    moveRegionCursor(root, 1);
    moveRegionCursor(root, 1);
    expect(regionCursor()?.id).toBe("row");
    expect(regionCursor()?.classList.contains("steer-cursor")).toBe(true);
    expect(activateRegionCursor()).toBe("press");
    expect(clicked).toHaveBeenCalledTimes(1);
    moveRegionCursor(root, 1);
    expect(activateRegionCursor()).toBe("type");
    expect(document.activeElement?.id).toBe("field");
    expect(document.querySelector(".steer-cursor")).toBeNull();
  });

  it("steps whole lines: a toolbar, then row by row past each row's own buttons", () => {
    document.body.innerHTML = `
      <div id="root">
        <button id="t1" data-top="0">reply</button>
        <button id="t2" data-top="0">delete</button>
        <div id="r1" role="button" data-top="20" data-height="30"><button id="r1b" data-top="22">☐</button></div>
        <div id="r2" role="button" data-top="50" data-height="30"><button id="r2b" data-top="52">☐</button></div>
      </div>`;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const top = Number(this.dataset.top ?? 0);
      const height = Number(this.dataset.height ?? 10);
      return { top, bottom: top + height, width: 10, height } as DOMRect;
    });
    const root = document.getElementById("root")!;
    const at = () => regionCursor()?.id;
    moveRegionCursorByLine(root, 1);
    expect(at()).toBe("t1");
    moveRegionCursorByLine(root, 1);
    expect(at()).toBe("r1");
    moveRegionCursorByLine(root, 1);
    expect(at()).toBe("r2");
    // From a row's own button, ↑ goes to the row above, not back onto its row.
    moveRegionCursor(root, 1);
    expect(at()).toBe("r2b");
    moveRegionCursorByLine(root, -1);
    expect(at()).toBe("r1");
    moveRegionCursorByLine(root, -1);
    moveRegionCursorByLine(root, -1);
    expect(at()).toBe("r2");
  });
});
