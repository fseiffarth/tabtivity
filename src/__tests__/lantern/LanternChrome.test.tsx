/**
 * The desktop chrome's components (plan step B): each renders nothing in
 * Classic (Fixed decision 11) and its Lantern self under `ui_style:
 * "lantern"`.
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setZoom: () => Promise.resolve() }) }));

import { ProjectLamp } from "../../components/lantern/ProjectLamp";
import { TabLamp } from "../../components/lantern/TabLamp";
import { lanternCliOfTab } from "../../components/lantern/tabLantern";
import { useActivityStore } from "../../stores/activity";
import { useSettingsStore } from "../../stores/settings";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import type { Settings } from "../../types";

const agent = (key: string, cmd = "claude"): TabEntry => ({ key, label: key, cmd, cwd: "/p", kind: "agent" });
const shell = (key: string): TabEntry => ({ key, label: key, cmd: "", cwd: "/p", kind: "shell" });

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
    const { container } = render(
      <>
        <TabLamp scope="p1" tab={agent("a")} />
        <ProjectLamp scope="p1" name="P1" />
      </>,
    );
    expect(container.innerHTML).toBe("");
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
