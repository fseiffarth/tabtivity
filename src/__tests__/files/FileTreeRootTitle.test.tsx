/**
 * The Files view's one title row (docs/side_panel_redesign_plan.md, step B):
 * in the docked side panel the tree's breadcrumb root reads the view's name
 * ("Files / sections", `SidePanelViewTitle`) instead of the home glyph, and the
 * folder total moved from that row to the column header under it — the same
 * header the wide layout sorts by. Elsewhere (the Files tab, whose strip names
 * the view) the root stays the home glyph.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act, fireEvent } from "@testing-library/react";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("../../stores/projects", () => ({ useProjectsStore: vi.fn() }));
vi.mock("../../stores/windows", () => ({
  useWindowsStore: () => ({ windows: [], refresh: vi.fn(), untrack: vi.fn(), closeApp: vi.fn() }),
}));
vi.mock("../../stores/settings", () => {
  const state = { settings: null, updateSettings: async () => {} };
  return {
    useSettingsStore: (selector?: (s: typeof state) => unknown) =>
      selector ? selector(state) : state,
  };
});

import { useProjectsStore } from "../../stores/projects";
import { SidePanel } from "../../components/layout/SidePanel";
import { SidePanelDockContext } from "../../components/files/SidePanelViewTitle";
import { clearFileViewSnapshots } from "../../lib/projects/fileViewSnapshots";

const mockUseProjectsStore = vi.mocked(useProjectsStore);

const ACTIVE_PROJECT = {
  id: "proj-1",
  name: "demoproj",
  status: "active",
  position: 0,
  local_file: "/tmp/demoproj/project.json",
};

const entry = (name: string, dir = false, size = 0) => ({
  name,
  path: `/tmp/demoproj/${name}`,
  is_dir: dir,
  size,
  extension: dir ? null : ".txt",
  mime: null,
  modified_secs: 1_700_000_000,
});

async function renderPanel(docked: boolean) {
  const r = await act(async () =>
    render(
      <SidePanelDockContext.Provider value={docked}>
        <SidePanel open={true} />
      </SidePanelDockContext.Provider>,
    ),
  );
  await screen.findByText("notes.txt");
  return r.container;
}

describe("Files view title row", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearFileViewSnapshots();
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "list_dir") return Promise.resolve([entry("src", true), entry("notes.txt", false, 2048)]);
      if (cmd === "git_file_statuses") return Promise.resolve({});
      if (cmd === "dir_size_breakdown") return Promise.resolve({ total: 4096, ignored: 0 });
      if (cmd === "dir_size") return Promise.resolve(4096);
      if (cmd === "git_status")
        return Promise.resolve({ staged: 0, unstaged: 0, untracked: 0, has_remote: false, is_repo: true });
      if (cmd === "git_unpushed_commits") return Promise.resolve([]);
      if (cmd === "get_project_panel_prefs") return Promise.resolve({});
      if (cmd === "list_project_endings") return Promise.resolve([]);
      return Promise.resolve(null);
    });
    const state = {
      projects: [ACTIVE_PROJECT],
      activeId: "proj-1",
      sidePanelFolderByProject: {},
      setSidePanelFolder: vi.fn(),
    } as unknown as ReturnType<typeof useProjectsStore>;
    mockUseProjectsStore.mockImplementation(((selector?: (s: typeof state) => unknown) =>
      selector ? selector(state) : state) as typeof useProjectsStore);
  });

  it("docked, the root crumb is the view's title and still goes back to the root", async () => {
    const container = await renderPanel(true);
    const toolbar = container.querySelector(".file-tree-toolbar") as HTMLElement;
    const title = toolbar.querySelector("h2.sp-view-title") as HTMLElement;
    expect(title.dataset.view).toBe("files");
    expect(title.classList.contains("side-dock-view-title")).toBe(true);
    const root = title.querySelector("button") as HTMLElement;
    expect(root.textContent).toBe("Files");
    expect(toolbar.querySelector(".file-tree-crumb--home")).toBeNull();
    // Still the root crumb: it lists the project root again.
    const listings = () => mockInvoke.mock.calls.filter(([cmd]) => cmd === "list_dir").length;
    const before = listings();
    await act(async () => { fireEvent.click(root); });
    expect(listings()).toBeGreaterThan(before);
  });

  it("outside the dock the root stays the home glyph and there is no second title", async () => {
    const container = await renderPanel(false);
    const toolbar = container.querySelector(".file-tree-toolbar") as HTMLElement;
    expect(toolbar.querySelector(".file-tree-crumb--home")).not.toBeNull();
    expect(toolbar.querySelector("h2")).toBeNull();
  });

  it("carries the folder total and the sort in the column header, not the toolbar", async () => {
    const container = await renderPanel(true);
    const toolbar = container.querySelector(".file-tree-toolbar") as HTMLElement;
    expect(toolbar.querySelector(".file-tree-path-total")).toBeNull();
    expect(toolbar.querySelector(".file-tree-sort")).toBeNull();
    const head = container.querySelector(".file-cols") as HTMLElement;
    expect(head.querySelector(".file-tree-path-total.file-cols-total")).not.toBeNull();
    // Name and Size sort from the header; the cells the narrow layout hides are still there for the wide one.
    expect(head.querySelector(".file-cols-name .file-cols-sort")).not.toBeNull();
    expect(head.querySelector(".file-cols-size .file-cols-sort")).not.toBeNull();
    expect(head.querySelector(".file-cols-name")?.getAttribute("aria-sort")).toBe("ascending");
  });
});
