/**
 * The status bar's project chip: the name, the branch with ↑ahead (a click
 * opens the Git view), and the agent counts, whose hover menu lists the agents
 * waiting on you before the working ones and jumps to the one clicked; a click
 * on the counts jumps to the first waiting one.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string) =>
    Promise.resolve(cmd === "git_branches" ? [{ name: "develop", is_current: true, is_remote: false, ahead: 18 }] : null),
  ),
}));
vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn(() => Promise.resolve()),
  listen: vi.fn(() => Promise.resolve(() => {})),
}));
const jumpToTab = vi.fn();
vi.mock("../../lib/shortcuts/tabJump", () => ({ jumpToTab: (...a: unknown[]) => jumpToTab(...a) }));

import { StatusBarContext } from "../../components/layout/StatusBarContext";
import { useActivityStore } from "../../stores/activity";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { useHeaderHoverMenuStore } from "../../stores/headerHoverMenu";

const tab = (key: string, label: string) => ({ key, label, cmd: "claude", cwd: "/p", kind: "agent" }) as TabEntry;

beforeEach(() => {
  useProjectsStore.setState({
    activeId: "p1",
    projects: [{ id: "p1", name: "Project One", directory: "/p", local_file: "/p/project.json" }] as never,
  });
  useTabsStore.setState({
    tabsByScope: { p1: [tab("a", "Split deck commits"), tab("b", "Tabdeck algorithm"), { ...tab("c", "shell"), cmd: "bash", kind: "shell" }] },
  });
  useActivityStore.setState({
    statusTabsByScope: {
      p1: [
        { key: "a", state: "working" },
        { key: "b", state: "needs-decision" },
        { key: "c", state: "working", shell: true },
      ],
    },
  });
});

afterEach(() => {
  cleanup();
  jumpToTab.mockClear();
  useHeaderHoverMenuStore.setState({ openId: null });
  useActivityStore.setState({ statusTabsByScope: {} });
  useTabsStore.setState({ tabsByScope: {} });
});

describe("status bar project chip", () => {
  it("shows the name, the branch ahead of its upstream and the agent counts (no shells)", async () => {
    render(<StatusBarContext />);
    expect(screen.getByText("Project One")).toBeTruthy();
    expect(await screen.findByText("develop")).toBeTruthy();
    expect(screen.getByText("↑18")).toBeTruthy();
    expect(document.querySelector(".statusbar-context-count.is-working")?.textContent).toMatch(/^1 /);
    expect(document.querySelector(".statusbar-context-count.is-waiting")?.textContent).toMatch(/^1 /);
  });

  it("counts an agent whose turn is over but whose command still runs", () => {
    useActivityStore.setState({
      statusTabsByScope: {
        p1: [
          { key: "a", state: "working" },
          { key: "b", state: "working", shell: true },
          { key: "c", state: "working", shell: true },
        ],
      },
    });
    render(<StatusBarContext />);
    expect(document.querySelector(".statusbar-context-count.is-working")?.textContent).toMatch(/^2 /);
  });

  it("opens the Git view from the branch", async () => {
    const seen = vi.fn();
    window.addEventListener("app:reveal-side-panel", seen);
    render(<StatusBarContext />);
    fireEvent.click(await screen.findByText("develop"));
    expect((seen.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({ view: "git" });
    window.removeEventListener("app:reveal-side-panel", seen);
  });

  it("lists waiting agents before working ones and jumps to the one picked", async () => {
    render(<StatusBarContext />);
    const part = document.querySelector<HTMLElement>(".statusbar-context-agents")!;
    act(() => {
      fireEvent.mouseEnter(part.parentElement!);
    });
    const rows = Array.from(document.querySelectorAll<HTMLElement>(".statusbar-agent-row"));
    expect(rows.map((r) => r.textContent)).toEqual(["Tabdeck algorithm", "Split deck commits"]);
    fireEvent.click(rows[1]);
    expect(jumpToTab).toHaveBeenCalledWith("p1", "a");
  });

  it("jumps to the first waiting agent on a click of the counts", () => {
    render(<StatusBarContext />);
    fireEvent.click(document.querySelector<HTMLElement>(".statusbar-context-agents")!);
    expect(jumpToTab).toHaveBeenCalledWith("p1", "b");
  });
});
