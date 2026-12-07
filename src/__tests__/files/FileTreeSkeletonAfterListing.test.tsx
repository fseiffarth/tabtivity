/**
 * The loading placeholder covers only the wait for the listing: once
 * `list_dir` has answered, a slow `git_file_statuses` (a big ignored folder)
 * must not keep it pulsing above rows that are already on screen.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act } from "@testing-library/react";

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

const mockUseProjectsStore = vi.mocked(useProjectsStore);

function useProject() {
  const state = {
    projects: [{
      id: "proj-1",
      name: "TestProject",
      status: "active",
      position: 0,
      local_file: "/tmp/test-project/project.json",
      git_type: "local",
    }],
    activeId: "proj-1",
    sidePanelFolderByProject: {},
    setSidePanelFolder: vi.fn(),
  } as unknown as ReturnType<typeof useProjectsStore>;
  mockUseProjectsStore.mockImplementation(((selector?: (s: typeof state) => unknown) =>
    selector ? selector(state) : state) as typeof useProjectsStore);
}

function setupInvoke() {
  mockInvoke.mockImplementation((cmd: string) => {
    if (cmd === "list_dir") {
      return Promise.resolve([
        { name: "a.txt", path: "/tmp/test-project/a.txt", is_dir: false, size: 1, extension: ".txt", mime: null },
      ]);
    }
    // Never answers: a git status still walking a large tree.
    if (cmd === "git_file_statuses") return new Promise(() => {});
    if (cmd === "git_unpushed_commits") return Promise.resolve([]);
    if (cmd === "load_project") return Promise.resolve({});
    if (cmd === "list_project_endings") return Promise.resolve([]);
    return Promise.resolve(null);
  });
}

describe("file tree loading placeholder", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupInvoke();
    useProject();
  });

  it("goes away once the rows are listed, while git status is still running", async () => {
    let container!: HTMLElement;
    await act(async () => {
      ({ container } = render(<SidePanel open={true} />));
    });
    await screen.findByText("a.txt");
    expect(container.querySelector(".file-tree-skeleton")).toBeNull();
  });
});
