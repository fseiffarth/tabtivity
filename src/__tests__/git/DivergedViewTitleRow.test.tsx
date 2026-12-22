/**
 * The Diverged view (docs/side_panel_redesign_plan.md, C5): its title row
 * carries "N files" and "Take newer for all"; each row's chip is a direction
 * (↑ newer here, ↓ newer on the host, + only here) with the word in its title.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import { ProjectFilesView } from "../../components/files/ProjectFilesView";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore } from "../../stores/tabs";
import { useSyncStore, type SyncEntryStatus } from "../../stores/remote/sync";
import { clearFileViewSnapshots } from "../../lib/projects/fileViewSnapshots";

const project = {
  id: "p", name: "Project", status: "active", position: 10, local_file: "/p/project.json",
  remote: { host: "gpu.example", remote_path: "/home/me/proj" },
};

const entry = (over: Partial<SyncEntryStatus>): SyncEntryStatus => ({
  state: "amber", selected: true, isDir: false, auto: false, excluded: false,
  hostMtime: 200, localMtime: 100, hostDiverged: false, localDiverged: false, hostChecked: true, ...over,
});

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  clearFileViewSnapshots();
  mockInvoke.mockImplementation(() => Promise.resolve([]));
  useProjectsStore.setState({ projects: [project] as never, activeId: "p", loaded: true });
  useTabsStore.setState({ scope: "p", tabsByScope: {} });
  useSyncStore.setState({
    byProject: {
      p: {
        "a-host.txt": entry({ hostDiverged: true }),
        "b-here.txt": entry({ localDiverged: true, hostMtime: 100, localMtime: 200 }),
        "c-only-here.txt": entry({ hostMtime: null, localDiverged: true }),
      },
    },
  });
});

async function mountOrange() {
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <ProjectFilesView scope="p" projectId="p" project={project as never} projectDir="/p"
        folder="" onFolderChange={() => {}} source="local" setSource={() => {}}
        active mountTree={false} containerClassName="test-view" view="orange" />,
    );
  });
  return view.container;
}

describe("Diverged view", () => {
  it("starts with the title, the file count and Take newer for all", async () => {
    const c = await mountOrange();
    const bar = c.querySelector(".diverged-view .sp-toolbar")!;
    expect(bar.querySelector("h2.sp-view-title")!.textContent).toBe("Diverged");
    expect(bar.querySelector(".sp-toolbar-meta")!.textContent).toBe("3 files");
    expect(bar.querySelector(".sp-toolbar-end")!.textContent).toContain("Take newer for all");
    expect(c.querySelectorAll(".sp-toolbar")).toHaveLength(1);
    // The automatic switch is a plain line under it, not a second toolbar.
    expect(c.querySelector(".orange-auto-row")).not.toBeNull();
  });

  it("gives each row a direction chip, the word in its title", async () => {
    const c = await mountOrange();
    const chip = (name: string) => (screen.getByText(name).closest(".sp-row") as HTMLElement).querySelector(".sp-chip") as HTMLElement;
    for (const name of ["a-host.txt", "b-here.txt", "c-only-here.txt"]) expect(chip(name).querySelector("svg")).not.toBeNull();
    expect(chip("a-host.txt").getAttribute("title")).toBe("Remote newer");
    expect(chip("b-here.txt").getAttribute("title")).toBe("Local newer");
    expect(chip("c-only-here.txt").getAttribute("title")).toBe("Local only");
    // up / down / plus are three different glyphs
    const shapes = ["a-host.txt", "b-here.txt", "c-only-here.txt"].map((n) => chip(n).querySelector("svg")!.innerHTML);
    expect(new Set(shapes).size).toBe(3);
    expect(c.querySelectorAll(".orange-head .orange-file-act")).not.toHaveLength(0);
  });
});
