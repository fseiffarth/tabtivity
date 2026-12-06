/**
 * The desktop chrome's components (plan step B): each renders nothing in
 * Classic (Fixed decision 11) and its Lantern self under `ui_style:
 * "lantern"`.
 */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setZoom: () => Promise.resolve() }) }));
vi.mock("../../components/cockpit/CockpitRoster", () => ({ jumpToRow: vi.fn() }));

import { jumpToRow } from "../../components/cockpit/CockpitRoster";
import { LanternQuay } from "../../components/lantern/LanternQuay";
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
      </>,
    );
    expect(container.innerHTML).toBe("");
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
    expect(lamps[1].getAttribute("data-kind")).toBe("shell");
    expect(lamps[1].getAttribute("data-shape")).toBe("square");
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
    expect(lamp()?.getAttribute("aria-label")).toBe("P1, asking");
  });

  it("draws no project lamp for a scope that is not restored", () => {
    setStyle("lantern");
    const { container } = render(<ProjectLamp scope="nope" name="N" />);
    expect(container.innerHTML).toBe("");
  });

  it("names the CLI by its registry id", () => {
    expect(lanternCliOfTab(agent("a", "/usr/bin/codex"))).toBe("codex");
    expect(lanternCliOfTab({ kind: "local_agent", cmd: "ollama" })).toBe("local");
    expect(lanternCliOfTab(shell("s"))).toBe("shell");
  });
});
