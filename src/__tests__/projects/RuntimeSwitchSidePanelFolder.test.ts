/**
 * `project-runtime-switched` carries a project's stored side-panel folder — a
 * stored path, not a listing, so it needs no connection: a remote project
 * opened offline used to come back with its side panel at the project root.
 *
 * The event restores no tabs (a scope's one restore is `restoreProjectScope`),
 * never replaces a folder this session already holds, and never writes the
 * value it just read back to the file it came from.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (ev: { payload: unknown }) => void;
const handlers = new Map<string, Handler>();

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, handler: Handler) => {
    handlers.set(name, handler);
    return Promise.resolve(() => handlers.delete(name));
  }),
  emit: vi.fn(() => Promise.resolve()),
}));

import { listenProjectRuntimeSwitched, useProjectsStore } from "../../stores/projects";
import { useRemoteStatusStore } from "../../stores/remote/remoteStatus";
import { useTabsStore } from "../../stores/tabs";
import type { ProjectEntry } from "../../types";

const remoteProject = {
  id: "rp",
  name: "Remote",
  local_file: "/state/rp/project.json",
  directory: "/mirror/rp",
  remote: { host: "h", user: "u", remote_path: "/r" },
} as unknown as ProjectEntry;

function switched(projectId: string, sidePanelFolder: string | null) {
  handlers.get("project-runtime-switched")?.({
    payload: {
      projectId,
      tabLayout: [{ key: "t1", label: "sh", cmd: "bash", cwd: "/r", kind: "shell" }],
      tabGroups: null,
      activeTabIndex: 0,
      fileTabs: [],
      sidePanelFolder,
      openedWindowIds: [],
    },
  });
}

beforeEach(async () => {
  handlers.clear();
  useProjectsStore.setState({ projects: [remoteProject], sidePanelFolderByProject: {} });
  useRemoteStatusStore.setState({ byProject: {} });
  useTabsStore.setState({ tabsByScope: {}, layoutByScope: {}, focusedGroupByScope: {} });
  await listenProjectRuntimeSwitched();
});

describe("runtime switch of a disconnected remote project", () => {
  it("restores the side-panel folder and no tabs", () => {
    switched("rp", "src/sub");
    expect(useProjectsStore.getState().sidePanelFolderByProject.rp).toBe("src/sub");
    expect(useTabsStore.getState().tabsByScope.rp).toBeUndefined();
  });

  it("leaves the folder alone when none was saved", () => {
    switched("rp", null);
    expect(useProjectsStore.getState().sidePanelFolderByProject.rp).toBeUndefined();
  });

  it("does not save the folder it just read", () => {
    invoke.mockClear();
    switched("rp", "src/sub");
    expect(invoke).not.toHaveBeenCalledWith("save_side_panel_folder", expect.anything());
  });

  it("keeps a folder this session already holds", () => {
    useProjectsStore.setState({ sidePanelFolderByProject: { rp: "docs" } });
    switched("rp", "src/sub");
    expect(useProjectsStore.getState().sidePanelFolderByProject.rp).toBe("docs");
  });
});
