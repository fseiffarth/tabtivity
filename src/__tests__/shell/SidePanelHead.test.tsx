/**
 * The side panel's head after round 2 (`docs/side_panel_redesign_plan.md`):
 * two lines (mark + name + ⋯ menu, one status line), no `.side-dock-view`
 * heading row, the remote connection strip only on a remote project, the
 * version in the ⋯ menu instead of a footer row, and no menu where the scope
 * has no project.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, act, fireEvent, screen } from "@testing-library/react";
import type { ProjectBox, ProjectEntry } from "../../types";

type InvokeArgs = Record<string, unknown> | undefined;
const invoke = vi.fn((cmd: string, _args?: InvokeArgs) =>
  Promise.resolve(cmd === "git_repo_root" ? null : cmd === "app_build_commit" ? "abc1234" : []),
);
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: InvokeArgs) => invoke(cmd, args),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import { SidePanel } from "../../components/layout/SidePanel";
import { useProjectsStore } from "../../stores/projects";
import { useBoxesStore } from "../../stores/boxes";
import { useTabsStore, ROOT_SCOPE } from "../../stores/tabs";
import { useRemoteStatusStore } from "../../stores/remote/remoteStatus";
import { version as APP_VERSION } from "../../../package.json";

const PROJECT = {
  id: "p1",
  name: "alpha",
  status: "active",
  position: 0,
  local_file: "/state/p1/project.json",
} as ProjectEntry;

const REMOTE = { ...PROJECT, remote: { host: "h", user: "u", remote_path: "/srv/p1", label: "lab-box" } } as ProjectEntry;

async function mount(railViewSwitcher = true) {
  let container!: HTMLElement;
  await act(async () => {
    ({ container } = render(<SidePanel open={true} railViewSwitcher={railViewSwitcher} />));
  });
  return container;
}

function setScope(project: ProjectEntry | null, scope: string) {
  useProjectsStore.setState({
    projects: project ? [project] : [],
    activeId: project?.id ?? null,
    loaded: true,
    rootDir: "/home/u/root",
    sidePanelFolderByProject: {},
  });
  useTabsStore.setState({ scope });
}

beforeEach(() => {
  invoke.mockClear();
  useBoxesStore.setState({ boxes: [], loaded: true });
  useRemoteStatusStore.setState({ byProject: {}, byHost: {} });
});

describe("the side panel's head", () => {
  it("is two lines: the project's mark, name and ⋯, then its status words", async () => {
    setScope(PROJECT, "p1");
    const container = await mount();
    const head = container.querySelector(".side-panel-header")!;
    const line = head.querySelector(".side-panel-head-line")!;
    expect(line.querySelector(".side-panel-mark")!.textContent).toBe("A");
    expect(line.querySelector(".side-panel-name")!.textContent).toBe("alpha");
    expect(line.querySelector(".project-menu-btn")).not.toBeNull();
    const words = head.querySelectorAll(".side-panel-status .side-panel-status-word");
    expect(words.length).toBeGreaterThan(0);
    // Words, not chips, and no icon buttons beside the name.
    expect(head.querySelector(".pill-popup-tag")).toBeNull();
    expect(head.querySelector(".side-panel-mobile-btn, .side-panel-solo-btn, .side-panel-ide-btn")).toBeNull();
  });

  it("has no heading row of its own: the view titles itself", async () => {
    setScope(PROJECT, "p1");
    const container = await mount();
    expect(container.querySelector(".side-dock-view")).toBeNull();
    expect(container.querySelector(".side-dock-view-actions")).toBeNull();
  });

  it("puts the version in the ⋯ menu's last line, not in a footer row", async () => {
    setScope(PROJECT, "p1");
    const container = await mount();
    expect(container.querySelector(".app-version-label")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByLabelText("Project menu for alpha"));
    });
    const line = document.querySelector(".project-menu-version")!;
    expect(line.textContent).toBe(`v${APP_VERSION} · abc1234`);
    // Settings and hide mode are rows now.
    expect(screen.getByText("Project settings…")).toBeTruthy();
    expect(screen.getByRole("menuitemcheckbox", { name: /Hide other projects/ })).toBeTruthy();
  });

  it("keeps the dev meters in the footer (and nothing else)", async () => {
    setScope(PROJECT, "p1");
    const container = await mount();
    // vitest is a dev build.
    expect(container.querySelector(".side-panel-frame-footer .debug-badge")).not.toBeNull();
    expect(container.querySelector(".side-panel-frame-footer .app-version-label")).toBeNull();
  });

  it("shows the connection strip only on a remote project", async () => {
    setScope(PROJECT, "p1");
    expect((await mount()).querySelector(".conn-strip")).toBeNull();
  });

  it("a remote project gets the strip under the head, and Disconnect/Remote machines in ⋯", async () => {
    setScope(REMOTE, "p1");
    useRemoteStatusStore.setState({ byProject: { p1: { ssh: "connected", vpn: "off" } }, byHost: {} });
    const container = await mount();
    const strip = container.querySelector(".conn-strip")!;
    expect(strip.textContent).toContain("Connected");
    // Not inside the head's two lines.
    expect(container.querySelector(".side-panel-header")!.contains(strip)).toBe(false);
    // The Logout button is gone from the head; the menu carries Disconnect.
    expect(container.querySelector(".side-panel-conn-logout")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByLabelText("Project menu for alpha"));
    });
    expect(screen.getByText("Remote machines…")).toBeTruthy();
    expect(screen.getByText("Disconnect from h")).toBeTruthy();
  });

  it("the root scope has a name but no ⋯ menu", async () => {
    setScope(null, ROOT_SCOPE);
    const container = await mount();
    expect(container.querySelector(".side-panel-name")!.textContent).toContain("Root");
    expect(container.querySelector(".project-menu-btn")).toBeNull();
    expect(container.querySelector(".side-panel-mark")).toBeNull();
  });

  it("a box scope keeps its icon and has no ⋯ menu", async () => {
    const box: ProjectBox = { id: "boxA", name: "boxA", member_ids: [], position: 10, folder: "/b/boxA" };
    useBoxesStore.setState({ boxes: [box] });
    setScope(null, "box:boxA");
    const container = await mount();
    expect(container.querySelector(".side-panel-name svg")).not.toBeNull();
    expect(container.querySelector(".project-menu-btn")).toBeNull();
    expect(container.querySelector(".side-panel-mark")).toBeNull();
    // The box has no single tree to draw the Files row: its actions row names the view.
    expect(container.querySelector(".files-actions-row .side-dock-view-title")!.textContent).toBe("Files");
    expect(container.querySelector(".files-actions-row [data-steering-search-toggle]")).not.toBeNull();
  });
});
