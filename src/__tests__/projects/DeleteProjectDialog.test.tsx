/**
 * The pill's "Delete project…": the archive is one click and says it frees no
 * space; deleting for good shows the size, needs the typed name, and never goes
 * through the archive.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}), emit: vi.fn().mockResolvedValue(undefined) }));

import { DeleteProjectDialog } from "../../components/projects/DeleteProjectDialog";
import { useProjectsStore } from "../../stores/projects";
import type { ProjectEntry } from "../../types";

const PROJECT = { id: "p1", name: "Thesis", status: "active", position: 0, local_file: "/w/thesis/project.json", directory: "/w/thesis" } as ProjectEntry;
const none = { total: 0, branches: [], verified: true };
let preview: () => Promise<unknown>;
const called = (cmd: string) => invoke.mock.calls.filter(([name]) => name === cmd).map(([, args]) => args);

async function show(project = PROJECT) {
  const onClose = vi.fn();
  useProjectsStore.setState({ projects: [project], activeId: null, loaded: true });
  await act(async () => {
    render(<DeleteProjectDialog project={project} hostPinned={false} onClose={onClose} />);
  });
  return onClose;
}
const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));
const tick = () => act(async () => void fireEvent.click(screen.getByRole("checkbox")));

describe("DeleteProjectDialog", () => {
  beforeEach(() => {
    invoke.mockReset();
    preview = async () => ({ bytes: 3 * 1024 ** 3, partial: false, folders: ["/w/thesis"], unsynced: none });
    invoke.mockImplementation((cmd: string) => (cmd === "project_delete_preview" ? preview() : Promise.resolve(null)));
  });

  it("archives with one click and shows the size", async () => {
    const onClose = await show();
    expect(screen.getByRole("status").textContent).toContain("3.0 GB");
    await press("Delete to archive");
    expect(called("archive_project")).toHaveLength(1);
    expect(called("delete_project_forever")).toHaveLength(0);
    expect(onClose).toHaveBeenCalled();
  });

  it("deletes for good only once the name is typed, without the archive", async () => {
    const onClose = await show();
    await tick();
    expect(screen.getByText("/w/thesis")).toBeTruthy();
    await press("Delete forever");
    expect(called("delete_project_forever")).toHaveLength(0);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Thesis" } });
    await press("Delete forever");
    expect(called("delete_project_forever")).toEqual([{ projectId: "p1" }]);
    expect(called("archive_project")).toHaveLength(0);
    expect(useProjectsStore.getState().projects).toEqual([]);
    expect(onClose).toHaveBeenCalled();
  });

  it("keeps the project listed when the deletion fails", async () => {
    invoke.mockImplementation((cmd: string) =>
      cmd === "project_delete_preview" ? preview() : cmd === "delete_project_forever" ? Promise.reject("could not remove") : Promise.resolve(null),
    );
    const onClose = await show();
    await tick();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Thesis" } });
    await press("Delete forever");
    expect(screen.getByText(/could not remove/)).toBeTruthy();
    expect(useProjectsStore.getState().projects).toHaveLength(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("says a VM's disk goes and warns about commits only this computer has", async () => {
    preview = async () => ({ bytes: 1, partial: true, folders: [], unsynced: { total: 2, branches: [{ name: "main", count: 2 }], verified: true } });
    await show({ ...PROJECT, remote: { host: "h" }, vm: {} } as unknown as ProjectEntry);
    expect(screen.getByRole("status").textContent).toContain("more than");
    await tick();
    expect(screen.getByText(/VM's disk/)).toBeTruthy();
    expect(screen.getByText(/main/)).toBeTruthy();
  });

  it("offers only the archive when the folder is not the project's alone", async () => {
    preview = () => Promise.reject("'/w' also holds the project “B”");
    await show();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByText(/also holds/)).toBeTruthy();
    await press("Delete to archive");
    expect(called("archive_project")).toHaveLength(1);
  });
});
