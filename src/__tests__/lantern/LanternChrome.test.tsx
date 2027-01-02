/**
 * The desktop chrome's components (plan step B): each renders nothing in
 * Classic (Fixed decision 11) and its Lantern self under `ui_style:
 * "lantern"`.
 */
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setZoom: () => Promise.resolve() }) }));
vi.mock("../../components/cockpit/CockpitRoster", () => ({ jumpToRow: vi.fn() }));
vi.mock("../../lib/terminal/terminalInput", async () => (await import("../helpers/terminalInputMock")).withAppInput({ writePtyInput: vi.fn(async () => {}) }));

import { invoke } from "@tauri-apps/api/core";
import { jumpToRow } from "../../components/cockpit/CockpitRoster";
import { writePtyInput } from "../../lib/terminal/terminalInput";
import { LanternQuay } from "../../components/lantern/LanternQuay";
import { LanternThreads, messageThreads } from "../../components/lantern/LanternThreads";
import { threadCardPlace } from "../../components/lantern/ThreadCard";
import { lastSenderTo } from "../../components/lantern/LanternQuay";
import { useLanternHandoffs } from "../../stores/lanternHandoffs";
import { useBoxesStore } from "../../stores/boxes";
import { useProjectsStore } from "../../stores/projects";
import type { ProjectEntry } from "../../types";
import { ProjectLamp } from "../../components/lantern/ProjectLamp";
import { TabLamp } from "../../components/lantern/TabLamp";
import { lanternCliOfTab } from "../../components/lantern/tabLantern";
import { useActivityStore } from "../../stores/activity";
import { useSettingsStore } from "../../stores/settings";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import type { Settings } from "../../types";

const agent = (key: string, cmd = "claude"): TabEntry => ({ key, label: key, cmd, cwd: "/p", kind: "agent" });
const shell = (key: string): TabEntry => ({ key, label: key, cmd: "", cwd: "/p", kind: "shell" });

/** Render and let the mount-time loads (the alerts feed) settle. */
async function renderSettled(ui: React.ReactElement) {
  const result = render(ui);
  await act(async () => {});
  return result;
}

function setStyle(style: "classic" | "lantern" | null) {
  useSettingsStore.setState({ settings: (style ? { ui_style: style } : {}) as Settings, loaded: true });
}

beforeEach(() => {
  useTabsStore.setState({ scope: "p1", tabsByScope: { p1: [agent("a"), agent("b", "codex"), shell("s")] } });
  useActivityStore.setState({ busyByTab: {}, attentionByTab: {}, lastDoneByTab: {} });
});

afterEach(() => {
  cleanup();
  useSettingsStore.setState({ settings: null, loaded: false });
});

describe("Classic renders no Lantern chrome", () => {
  it.each([null, "classic"] as const)("with ui_style %s", (style) => {
    setStyle(style);
    useActivityStore.setState({ attentionByTab: { "p1:a": "decision" }, busyByTab: { "p1:b": true } });
    const { container } = render(
      <>
        <TabLamp scope="p1" tab={agent("a")} />
        <ProjectLamp scope="p1" name="P1" />
        <LanternQuay />
        <LanternThreads />
      </>,
    );
    expect(container.innerHTML).toBe("");
  });
});

describe("a deck tab's lamp", () => {
  const deck = (viewer: TabEntry["viewer"]): TabEntry => ({ key: "d", label: "talk.tabdeck.json", cmd: "", cwd: "/p", kind: "embed", viewer });

  it("is a still, idle lamp with no bloom and no pty id, under Lantern only", () => {
    setStyle("lantern");
    const { container } = render(<TabLamp scope="p1" tab={deck("tabdeck")} />);
    const lamp = container.querySelector<HTMLElement>(".ln-tab-lamp")!;
    expect(lamp.getAttribute("aria-label")).toBe("Presentation");
    expect(lamp.dataset.kind).toBe("idle");
    expect(lamp.hasAttribute("data-still")).toBe(true);
    expect(lamp.hasAttribute("data-ln-pty")).toBe(false);
    expect(lamp.querySelector(".ln-lamp-glyph svg")).not.toBeNull();
    fireEvent.contextMenu(lamp);
    expect(document.querySelectorAll(".ln-bloom-petal")).toHaveLength(0);
    cleanup();
    setStyle("classic");
    expect(render(<TabLamp scope="p1" tab={deck("tabdeck")} />).container.innerHTML).toBe("");
  });

  it("is drawn for an older eldeck viewer id, not for another viewer", () => {
    setStyle("lantern");
    expect(render(<TabLamp scope="p1" tab={deck("eldeck" as TabEntry["viewer"])} />).container.querySelector(".ln-tab-lamp")).not.toBeNull();
    cleanup();
    expect(render(<TabLamp scope="p1" tab={deck("pdf")} />).container.innerHTML).toBe("");
  });
});

describe("the bloom (B4)", () => {
  const petals = () => [...document.querySelectorAll<HTMLButtonElement>(".ln-bloom-petal")];

  it("opens four petals on a right click, keeping the tab's own menu out", () => {
    setStyle("lantern");
    useActivityStore.setState({ attentionByTab: { "p1:a": "decision" } });
    const tabMenu = vi.fn();
    const { container } = render(
      <div onContextMenu={tabMenu}>
        <TabLamp scope="p1" tab={agent("a")} />
      </div>,
    );
    fireEvent.contextMenu(container.querySelector(".ln-lamp")!);
    expect(tabMenu).not.toHaveBeenCalled();
    expect(petals().map((p) => p.dataset.bloom)).toEqual(["answer", "open", "stop", "continue"]);
    expect(petals().map((p) => p.disabled)).toEqual([false, false, true, false]);
    fireEvent.click(petals()[0]);
    expect(jumpToRow).toHaveBeenCalledWith("p1:a");
    expect(petals()).toHaveLength(0);
  });

  it("keeps every petal inside the window for a lamp in the top left corner", () => {
    setStyle("lantern");
    const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(140);
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(30);
    try {
      const { container } = render(<TabLamp scope="p1" tab={agent("a")} />);
      const lamp = container.querySelector(".ln-lamp")!;
      lamp.getBoundingClientRect = () => new DOMRect(10, 40, 20, 20);
      fireEvent.contextMenu(lamp);
      const bloom = document.querySelector<HTMLElement>(".ln-bloom")!;
      // Centre 64 px + half a petal + the 8 px margin from each edge; the box is 112 px around it.
      expect(bloom.style.left).toBe(`${64 + 70 + 8 - 112}px`);
      expect(bloom.style.top).toBe(`${64 + 15 + 8 - 112}px`);
    } finally {
      width.mockRestore();
      height.mockRestore();
    }
  });

  it("opens on a 450 ms hold, not on a click or a drag", () => {
    vi.useFakeTimers();
    try {
      setStyle("lantern");
      const { container } = render(<TabLamp scope="p1" tab={agent("a")} />);
      const lamp = container.querySelector(".ln-lamp")!;
      fireEvent.pointerDown(lamp, { button: 0, clientX: 5, clientY: 5 });
      fireEvent.pointerUp(window);
      act(() => vi.advanceTimersByTime(500));
      expect(petals()).toHaveLength(0);
      fireEvent.pointerDown(lamp, { button: 0, clientX: 5, clientY: 5 });
      fireEvent.pointerMove(window, { clientX: 40, clientY: 5 });
      act(() => vi.advanceTimersByTime(500));
      expect(petals()).toHaveLength(0);
      fireEvent.pointerDown(lamp, { button: 0, clientX: 5, clientY: 5 });
      act(() => vi.advanceTimersByTime(449));
      expect(petals()).toHaveLength(0);
      act(() => vi.advanceTimersByTime(1));
      expect(petals()).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is the same four rows as a menu under calm, and Stop interrupts a working turn", async () => {
    useSettingsStore.setState({ settings: { ui_style: "lantern", lantern_calm: true } as Settings, loaded: true });
    useActivityStore.setState({ busyByTab: { "p1:a": true } });
    const { container } = render(<TabLamp scope="p1" tab={agent("a")} />);
    fireEvent.contextMenu(container.querySelector(".ln-lamp")!);
    expect(petals()).toHaveLength(0);
    const rows = [...document.querySelectorAll<HTMLButtonElement>(".ln-bloom-menu .tab-new-menu-item")];
    expect(rows.map((r) => r.dataset.bloom)).toEqual(["answer", "open", "stop", "continue"]);
    expect(rows.map((r) => r.disabled)).toEqual([true, false, false, true]);
    fireEvent.click(rows[2]);
    // After the pane leaves tmux's copy mode (`writeAppInput`).
    await waitFor(() => expect(writePtyInput).toHaveBeenCalledWith("p1:a", new TextEncoder().encode("\u001b")));
  });

  it("opens the menu form from the context-menu key on a Quay lamp", async () => {
    setStyle("lantern");
    useProjectsStore.setState({ projects: [{ id: "p1", name: "Thesis", status: "active", position: 1, local_file: "/p1/project.json" } as ProjectEntry] });
    useBoxesStore.setState({ boxes: [] });
    useActivityStore.setState({ attentionByTab: { "p1:a": "decision" } });
    const { container } = await renderSettled(<LanternQuay />);
    fireEvent.keyDown(container.querySelector(".ln-quay-lamp")!, { key: "ContextMenu" });
    expect(document.querySelectorAll(".ln-bloom-menu .tab-new-menu-item")).toHaveLength(4);
  });
});

describe("Threads (B7)", () => {
  const msg = (fromTab: string, toTab: string, agoMs: number) => ({
    id: `${fromTab}>${toTab}@${agoMs}`,
    fromTab,
    toTab,
    sentAt: new Date(Date.now() - agoMs).toISOString(),
    text: "",
    read: false,
  });

  beforeEach(() => {
    useLanternHandoffs.setState({ handoffs: [] });
  });

  it("keys a message's ends by the lamps' pty ids and drops a closed tab", () => {
    const tabs = [{ ...agent("a"), id: "A" }, { ...agent("b"), id: "B" }];
    expect(messageThreads("p1", tabs, [msg("A", "B", 0), msg("A", "gone", 0)]).map((m) => [m.fromTab, m.toTab])).toEqual([["p1:a", "p1:b"]]);
  });

  it("names the newest sender within ten minutes on a Quay card", () => {
    const messages = [msg("A", "B", 20 * 60_000), msg("C", "B", 60_000), msg("D", "B", 30_000), msg("B", "A", 0)];
    expect(lastSenderTo(messages, "B", Date.now())?.fromTab).toBe("D");
    expect(lastSenderTo(messages.slice(0, 1), "B", Date.now())).toBeNull();
  });

  it("keeps hand-offs in memory, the newest twenty for half an hour", () => {
    const note = useLanternHandoffs.getState().note;
    note("p1:a", "p1:a");
    note("p1:a", "p1:b", 0);
    note("p1:b", "p1:c", 31 * 60_000);
    expect(useLanternHandoffs.getState().handoffs).toEqual([{ fromTab: "p1:b", toTab: "p1:c", at: 31 * 60_000 }]);
  });

  it("draws a dashed hand-off line between two lamps on screen", async () => {
    setStyle("lantern");
    useProjectsStore.setState({ projects: [{ id: "p1", name: "Thesis", status: "active", position: 1, local_file: "/p1/project.json" } as ProjectEntry] });
    useLanternHandoffs.getState().note("p1:a", "p1:b");
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 10, top: 10, width: 20, height: 20 } as DOMRect);
    try {
      const { container } = await renderSettled(
        <>
          <TabLamp scope="p1" tab={agent("a")} />
          <TabLamp scope="p1" tab={agent("b")} />
          <LanternThreads />
        </>,
      );
      expect([...container.querySelectorAll(".ln-thread")].map((g) => g.getAttribute("data-kind"))).toEqual(["handoff"]);
      expect(container.querySelector(".ln-thread path")?.getAttribute("d")).toMatch(/^M/);
    } finally {
      rect.mockRestore();
    }
  });

  it("draws no line to a lamp scrolled out of its tab strip, until it is scrolled back", async () => {
    setStyle("lantern");
    useProjectsStore.setState({ projects: [{ id: "p1", name: "Thesis", status: "active", position: 1, local_file: "/p1/project.json" } as ProjectEntry] });
    useLanternHandoffs.getState().note("p1:a", "p1:b");
    // The strip ends at 200; b's lamp sits past it, still inside the window.
    let bLeft = 380;
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("tab-strip")) return { left: 0, top: 0, width: 200, height: 40 } as DOMRect;
      return { left: this.dataset.lnPty === "p1:b" ? bLeft : 10, top: 10, width: 20, height: 20 } as DOMRect;
    });
    try {
      const { container } = await renderSettled(
        <>
          <div className="tab-strip">
            <TabLamp scope="p1" tab={agent("a")} />
            <TabLamp scope="p1" tab={agent("b")} />
          </div>
          <LanternThreads />
        </>,
      );
      expect(container.querySelector(".ln-thread")).toBeNull();
      bLeft = 120;
      fireEvent.scroll(container.querySelector(".tab-strip")!);
      await waitFor(() => expect(container.querySelector(".ln-thread")).not.toBeNull());
    } finally {
      rect.mockRestore();
    }
  });
});

describe("Threads: edge stubs, focus and the hover card", () => {
  beforeEach(() => {
    useLanternHandoffs.setState({ handoffs: [] });
    setStyle("lantern");
    useProjectsStore.setState({ projects: [{ id: "p1", name: "Thesis", status: "active", position: 1, local_file: "/p1/project.json" } as ProjectEntry] });
  });

  /** Strip 0..200 (bottom 40), lamps at their `left`, the right chevron at 210. */
  function layout(lefts: Record<string, number>) {
    return vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("tab-strip")) return { left: 0, top: 0, width: 200, height: 40 } as DOMRect;
      if (this.classList.contains("tab-scroll-btn")) return { left: 210, top: 8, width: 24, height: 24 } as DOMRect;
      return { left: lefts[this.dataset.lnPty ?? ""] ?? 10, top: 10, width: 20, height: 20 } as DOMRect;
    });
  }

  it("runs a thread to the counted chevron when its partner is scrolled out", async () => {
    useLanternHandoffs.getState().note("p1:a", "p1:b");
    const rect = layout({ "p1:a": 10, "p1:b": 380 });
    try {
      const { container } = await renderSettled(
        <>
          <div className="tab-bar">
            <div className="tab-strip">
              <TabLamp scope="p1" tab={agent("a")} />
              <TabLamp scope="p1" tab={agent("b")} />
            </div>
            <button type="button" className="tab-scroll-btn right" />
          </div>
          <LanternThreads />
        </>,
      );
      // The rail ends under the chevron (centre 222), its riser rising into it.
      await waitFor(() => expect(container.querySelector(".ln-thread-rail")?.getAttribute("d")).toMatch(/Q 222 44 222 41 V 33$/));
      expect(container.querySelectorAll(".ln-thread-head")).toHaveLength(1);
    } finally {
      rect.mockRestore();
    }
  });

  it("focuses a hovered tab's threads, rings the partner, and shows what a rail joins", async () => {
    const tabs = [{ ...agent("a"), id: "A", label: "Deck" }, { ...agent("b"), id: "B", label: "Commit" }, { ...agent("c"), id: "C", label: "Docs" }];
    useTabsStore.setState({ scope: "p1", tabsByScope: { p1: tabs } });
    useLanternHandoffs.getState().note("p1:a", "p1:b");
    useLanternHandoffs.getState().note("p1:c", "p1:a");
    const rect = layout({ "p1:a": 10, "p1:b": 60, "p1:c": 110 });
    try {
      const { container } = await renderSettled(
        <>
          <div className="tab-strip">
            {tabs.map((tab) => (
              <div key={tab.key} className="tab">
                <TabLamp scope="p1" tab={tab} />
              </div>
            ))}
          </div>
          <LanternThreads />
        </>,
      );
      await waitFor(() => expect(container.querySelectorAll(".ln-thread")).toHaveLength(2));
      fireEvent.pointerOver(container.querySelectorAll(".tab")[1]);
      await waitFor(() => expect(container.querySelector(".ln-threads")?.hasAttribute("data-focus")).toBe(true));
      expect(container.querySelectorAll(".ln-thread[data-focused]")).toHaveLength(1);
      expect([...container.querySelectorAll("[data-ln-thread-partner]")].map((el) => (el as HTMLElement).dataset.lnPty)).toEqual(["p1:a"]);

      fireEvent.pointerOver(container.querySelector(".ln-threads")!.parentElement!);
      const hit = container.querySelector(".ln-thread[data-kind='handoff'] .ln-thread-hit")!;
      fireEvent.pointerEnter(hit, { clientX: 40 });
      const card = await waitFor(() => {
        const el = document.querySelector(".ln-thread-card");
        expect(el).not.toBeNull();
        return el!;
      });
      expect(card.textContent).toMatch(/Deck|Docs|Commit/);
      fireEvent.pointerLeave(hit);
      await waitFor(() => expect(document.querySelector(".ln-thread-card")).toBeNull());
    } finally {
      rect.mockRestore();
    }
  });

  it("lists every message of the pair in a card the pointer can enter, and unfolds the clicked one", async () => {
    const tabs = [{ ...agent("a"), id: "A", label: "Deck" }, { ...agent("b"), id: "B", label: "Commit" }, { ...agent("c"), id: "C", label: "Docs" }];
    useTabsStore.setState({ scope: "p1", tabsByScope: { p1: tabs } });
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const mail = [
      { id: "m1", fromTab: "A", toTab: "B", sentAt: at(45), text: "first question", read: true },
      { id: "m2", fromTab: "B", toTab: "A", sentAt: at(3), text: "second", read: true, replyTo: "m1" },
      { id: "m3", fromTab: "A", toTab: "B", sentAt: at(1), text: "third", read: false },
      { id: "m4", fromTab: "C", toTab: "B", sentAt: at(2), text: "other pair", read: false },
    ];
    vi.mocked(invoke).mockImplementation(async (cmd) => (cmd === "tabs_mcp_traffic" ? mail : []));
    const rect = layout({ "p1:a": 10, "p1:b": 60, "p1:c": 110 });
    try {
      const { container } = await renderSettled(
        <>
          <div className="tab-strip">
            {tabs.map((tab) => (
              <TabLamp key={tab.key} scope="p1" tab={tab} />
            ))}
          </div>
          <LanternThreads />
        </>,
      );
      await waitFor(() => expect(container.querySelectorAll(".ln-thread")).toHaveLength(2));
      // Newest pair first: A and B.
      const [hit, otherHit] = container.querySelectorAll(".ln-thread-hit");
      const card = () => document.querySelector(".ln-thread-card");
      vi.useFakeTimers();
      fireEvent.pointerEnter(hit, { clientX: 40 });
      const rows = [...card()!.querySelectorAll("button")];
      expect(rows.map((row) => row.querySelector(".tab-popup-prompt")?.textContent)).toEqual(["third", "second", "first question"]);

      // On the way into the card the pointer crosses the other rail.
      fireEvent.pointerLeave(hit);
      fireEvent.pointerEnter(otherHit, { clientX: 40 });
      fireEvent.pointerLeave(otherHit);
      fireEvent.pointerEnter(card()!);
      act(() => void vi.advanceTimersByTime(2_000));
      expect(card()?.textContent).toContain("first question");

      fireEvent.click(rows[1]);
      expect(rows[1].getAttribute("aria-expanded")).toBe("true");
      const detail = card()!.querySelector(".ln-thread-card-detail")!;
      expect(detail.querySelector(".ln-thread-card-text")?.textContent).toBe("second");
      expect(detail.textContent).toContain("Reply to: first question");
      fireEvent.click(rows[1]);
      expect(card()!.querySelector(".ln-thread-card-detail")).toBeNull();

      fireEvent.pointerLeave(card()!);
      act(() => void vi.advanceTimersByTime(2_000));
      expect(card()).toBeNull();

      // Rested on, the other rail does take over.
      fireEvent.pointerEnter(hit, { clientX: 40 });
      fireEvent.pointerLeave(hit);
      fireEvent.pointerEnter(otherHit, { clientX: 40 });
      act(() => void vi.advanceTimersByTime(2_000));
      expect(card()?.textContent).toContain("other pair");
    } finally {
      vi.useRealTimers();
      vi.mocked(invoke).mockImplementation(async () => []);
      rect.mockRestore();
    }
  });

  it("keeps the card in the window, on the side with room", () => {
    const view = { width: 1000, height: 800 };
    expect(threadCardPlace(20, 100, view)).toEqual({ left: 8, width: 380, top: 110, maxHeight: 480 });
    expect(threadCardPlace(990, 700, view)).toEqual({ left: 612, width: 380, bottom: 110, maxHeight: 480 });
    expect(threadCardPlace(150, 100, { width: 300, height: 300 })).toEqual({ left: 8, width: 284, top: 110, maxHeight: 182 });
  });
});

describe("Surfacing (B3)", () => {
  const animate = vi.fn();
  beforeEach(() => {
    useProjectsStore.setState({ projects: [{ id: "p1", name: "Thesis", status: "active", position: 1, local_file: "/p1/project.json" } as ProjectEntry] });
    useBoxesStore.setState({ boxes: [] });
    (HTMLElement.prototype as unknown as { animate: unknown }).animate = animate;
  });
  afterEach(() => {
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate;
  });

  async function askAfterMount(calm: boolean) {
    useSettingsStore.setState({ settings: { ui_style: "lantern", lantern_calm: calm } as Settings, loaded: true });
    const { container } = await renderSettled(
      <>
        <TabLamp scope="p1" tab={agent("a")} />
        <LanternQuay />
      </>,
    );
    act(() => useActivityStore.setState({ attentionByTab: { "p1:a": "decision" } }));
    return container;
  }

  it("flies the tab's lamp into a card that arrives, and fades the card in", async () => {
    // jsdom lays nothing out: put every element on screen.
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 10, top: 10, width: 20, height: 20 } as DOMRect);
    const container = await askAfterMount(false);
    rect.mockRestore();
    const card = container.querySelector(".ln-quay-card");
    expect(card?.hasAttribute("data-arriving")).toBe(true);
    expect(animate).toHaveBeenCalledTimes(1);
    const [frames, timing] = animate.mock.calls[0];
    expect(frames[1]).toEqual({ transform: "none" });
    expect(timing.duration).toBe(420);
  });

  it("drops the flight under calm and keeps the fade", async () => {
    const container = await askAfterMount(true);
    expect(container.querySelector(".ln-quay-card")?.hasAttribute("data-arriving")).toBe(true);
    expect(animate).not.toHaveBeenCalled();
  });

  it("surfaces nothing on the band's first reading", async () => {
    setStyle("lantern");
    useActivityStore.setState({ attentionByTab: { "p1:a": "decision" } });
    const { container } = await renderSettled(<LanternQuay />);
    expect(container.querySelector(".ln-quay-card")?.hasAttribute("data-arriving")).toBe(false);
  });
});

describe("the Quay (B2)", () => {
  beforeEach(() => {
    useProjectsStore.setState({ projects: [{ id: "p1", name: "Thesis", status: "active", position: 1, local_file: "/p1/project.json" } as ProjectEntry] });
    useBoxesStore.setState({ boxes: [] });
  });

  it("folds to one quiet line while nothing waits", async () => {
    setStyle("lantern");
    const { container } = await renderSettled(<LanternQuay />);
    expect(container.querySelector(".ln-quay")?.hasAttribute("data-empty")).toBe(true);
    expect(container.textContent).toContain("Nothing waits on you.");
    expect(container.querySelector(".ln-quay-card")).toBeNull();
  });

  it("draws an asking agent as a question card whose Answer goes to the tab", async () => {
    setStyle("lantern");
    useActivityStore.setState({ attentionByTab: { "p1:a": "decision", "p1:b": "interrupted" } });
    const { container } = await renderSettled(<LanternQuay />);
    const cards = [...container.querySelectorAll<HTMLElement>(".ln-quay-card")];
    expect(cards.map((card) => card.dataset.kind)).toEqual(["alert", "question"]);
    expect(container.querySelector(".ln-quay-count")?.textContent).toBe("1 waiting · 1 alert");
    const answer = [...cards[1].querySelectorAll("button")].find((b) => b.textContent === "Answer")!;
    fireEvent.click(answer);
    expect(jumpToRow).toHaveBeenCalledWith("p1:a");
    expect(cards[1].querySelector(".ln-lamp")?.getAttribute("data-kind")).toBe("asking");
  });

  it("in hide mode keeps alerts and other projects' agents off the band", async () => {
    useSettingsStore.setState({ settings: { ui_style: "lantern", bar_solo: true } as Settings, loaded: true });
    useProjectsStore.setState({
      projects: [
        { id: "p1", name: "Thesis", status: "active", position: 1, local_file: "/p1/project.json" } as ProjectEntry,
        { id: "p2", name: "Private", status: "active", position: 2, local_file: "/p2/project.json" } as ProjectEntry,
      ],
    });
    useTabsStore.setState({ scope: "p1", tabsByScope: { p1: [agent("a")], p2: [agent("x")] } });
    useActivityStore.setState({ attentionByTab: { "p1:a": "decision", "p2:x": "decision" } });
    const { container } = await renderSettled(<LanternQuay />);
    const cards = [...container.querySelectorAll<HTMLElement>(".ln-quay-card")];
    expect(cards.map((card) => card.dataset.kind)).toEqual(["question"]);
    expect(container.textContent).not.toContain("Private");
    expect(container.querySelector(".ln-quay-count")?.textContent).toBe("1 waiting");
  });

  it("draws each card as a one-line chip whose line opens the whole card, closed by its action", async () => {
    setStyle("lantern");
    vi.mocked(jumpToRow).mockClear();
    useActivityStore.setState({ attentionByTab: { "p1:b": "interrupted" } });
    const { container } = await renderSettled(<LanternQuay />);
    const chip = container.querySelector<HTMLElement>(".ln-quay-card[data-chip]")!;
    expect(chip.querySelector(".ln-quay-body")).toBeNull();
    expect(chip.querySelector(".ln-quay-who")?.textContent).toBe("b · Thesis");
    fireEvent.click(chip.querySelector(".ln-quay-who")!);
    const pop = document.querySelector(".ln-quay-pop");
    expect(pop?.querySelector(".ln-quay-body")?.textContent).toBe("You stopped this turn. Continue it, or open the tab.");
    expect(chip.querySelector(".ln-quay-who")?.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click([...pop!.querySelectorAll("button")].find((b) => b.textContent === "Open")!);
    expect(jumpToRow).toHaveBeenCalledWith("p1:b");
    expect(document.querySelector(".ln-quay-pop")).toBeNull();
  });
});

describe("lamps (B1)", () => {
  it("lights an agent tab and a shell, never a viewer tab", () => {
    setStyle("lantern");
    useActivityStore.setState({ attentionByTab: { "p1:a": "decision" }, busyByTab: { "p1:s": true } });
    const { container } = render(
      <>
        <TabLamp scope="p1" tab={agent("a")} />
        <TabLamp scope="p1" tab={shell("s")} />
        <TabLamp scope="p1" tab={{ key: "v", label: "v", cmd: "", cwd: "/p", kind: "embed" }} />
      </>,
    );
    const lamps = container.querySelectorAll(".ln-lamp");
    expect(lamps).toHaveLength(2);
    expect(lamps[0].getAttribute("data-kind")).toBe("asking");
    expect(lamps[0].getAttribute("data-ln-pty")).toBe("p1:a");
    expect(lamps[0].getAttribute("aria-label")).toBe("Claude, a, asking");
    expect(lamps[0].getAttribute("title")).toBe("Claude, a, asking");
    expect(lamps[1].getAttribute("data-kind")).toBe("shell");
    expect(lamps[1].getAttribute("title")).toBe("Shell, s, running");
    expect(lamps[1].getAttribute("data-shape")).toBe("square");
  });

  it("draws a tab's kind as a symbol, not the CLI's letter", () => {
    setStyle("lantern");
    const { container } = render(
      <>
        <TabLamp scope="p1" tab={agent("a", "codex")} />
        <TabLamp scope="p1" tab={{ key: "l", label: "l", cmd: "ollama", cwd: "/p", kind: "local_agent" }} />
        <TabLamp scope="p1" tab={shell("s")} />
      </>,
    );
    const lamps = [...container.querySelectorAll(".ln-lamp")];
    expect(lamps).toHaveLength(3);
    for (const lamp of lamps) {
      expect(lamp.querySelector(".ln-lamp-monogram")).toBeNull();
      expect(lamp.querySelector(".ln-lamp-glyph svg")).not.toBeNull();
      expect(lamp.textContent).toBe("");
    }
    const drawn = lamps.map((lamp) => lamp.querySelector(".ln-lamp-glyph")!.innerHTML);
    expect(new Set(drawn).size).toBe(3);
  });

  it("rolls a project's tabs up into its most urgent lamp and follows the store", () => {
    setStyle("lantern");
    useActivityStore.setState({ busyByTab: { "p1:b": true } });
    const { container } = render(<ProjectLamp scope="p1" name="P1" />);
    const lamp = () => container.querySelector(".ln-lamp");
    expect(lamp()?.getAttribute("data-kind")).toBe("working");
    expect(lamp()?.textContent).toBe("X");
    act(() => useActivityStore.setState({ attentionByTab: { "p1:a": "decision" } }));
    expect(lamp()?.getAttribute("data-kind")).toBe("asking");
    expect(lamp()?.getAttribute("aria-label")).toBe("P1: Claude · asking");
    expect(lamp()?.getAttribute("title")).toBe("P1: Claude · asking");
  });

  it("names the CLI behind the monogram, a local model and a shell included", () => {
    setStyle("lantern");
    useTabsStore.setState({
      tabsByScope: {
        p2: [agent("b", "codex")],
        p3: [{ key: "l", label: "l", cmd: "ollama", cwd: "/p", kind: "local_agent" }],
        p4: [shell("s")],
      },
    });
    useActivityStore.setState({ busyByTab: { "p2:b": true, "p3:l": true, "p4:s": true } });
    const { container } = render(
      <>
        <ProjectLamp scope="p2" name="P2" />
        <ProjectLamp scope="p3" name="P3" />
        <ProjectLamp scope="p4" name="P4" />
      </>,
    );
    const titles = [...container.querySelectorAll(".ln-lamp")].map((lamp) => lamp.getAttribute("title"));
    expect(titles).toEqual(["P2: Codex · working", "P3: Local model · working", "P4: Shell · running"]);
  });

  it("draws no project lamp for a scope that is not restored", () => {
    setStyle("lantern");
    const { container } = render(<ProjectLamp scope="nope" name="N" />);
    expect(container.innerHTML).toBe("");
  });

  it("draws the pill's folder in the lamp's core, and alone where there is no lamp", () => {
    setStyle("lantern");
    useTabsStore.setState({ tabsByScope: { p1: [agent("a")] } });
    useActivityStore.setState({ busyByTab: { "p1:a": true } });
    const folder = <span className="pill-folder-icon" />;
    const { container } = render(
      <>
        <ProjectLamp scope="p1" name="P1" folder={folder} />
        <ProjectLamp scope="nope" name="N" folder={folder} />
      </>,
    );
    const lamp = container.querySelector(".ln-lamp");
    expect(lamp?.querySelector(".ln-lamp-core .ln-lamp-glyph .pill-folder-icon")).not.toBeNull();
    expect(lamp?.querySelector(".ln-lamp-monogram")).toBeNull();
    expect(container.querySelectorAll(".pill-folder-icon")).toHaveLength(2);
    expect(container.querySelectorAll(".ln-lamp")).toHaveLength(1);
  });

  it("shows the bare folder in Classic", () => {
    setStyle("classic");
    const { container } = render(<ProjectLamp scope="p1" name="P1" folder={<span className="pill-folder-icon" />} />);
    expect(container.innerHTML).toBe('<span class="pill-folder-icon"></span>');
  });

  it("names the CLI by its registry id", () => {
    expect(lanternCliOfTab(agent("a", "/usr/bin/codex"))).toBe("codex");
    expect(lanternCliOfTab({ kind: "local_agent", cmd: "ollama" })).toBe("local");
    expect(lanternCliOfTab(shell("s"))).toBe("shell");
  });
});
