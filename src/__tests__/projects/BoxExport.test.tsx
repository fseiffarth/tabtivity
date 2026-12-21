/**
 * Exporting and importing a whole box (`docs/box_export_plan.md`, step C).
 *
 * Pinned: the box pill's menu opens the project-set export dialog in box mode
 * with the box's members ticked and sends `boxId`; the box's own parts are
 * dimmed while the switch that carries them is off; and the set import dialog
 * makes the box only after every member landed, only while its row is ticked,
 * and joins (never recreates) a box of that name already here.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act, cleanup, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { mockInvoke, mockSave } = vi.hoisted(() => ({ mockInvoke: vi.fn(), mockSave: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
  emit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: mockSave, open: vi.fn().mockResolvedValue(null) }));

import { ProjectSwitcher } from "../../components/layout/ProjectSwitcher";
import { ProjectSetExportDialog, boxPartBytes } from "../../components/projects/ProjectSetExportDialog";
import { ProjectSetImportDialog } from "../../components/projects/ProjectSetImportDialog";
import { useProjectsStore } from "../../stores/projects";
import { useBoxesStore } from "../../stores/boxes";
import { resetBoxSlice } from "../../stores/boxSlice";
import { useRemoteStatusStore } from "../../stores/remote/remoteStatus";
import type {
  BoxExportPreview,
  BundleInfo,
  ExportPreview,
  ImportBoxResult,
  ProjectBox,
  ProjectEntry,
  SetInfo,
} from "../../types";

const MB = 1024 * 1024;

const proj = (id: string, name: string, position = 10): ProjectEntry => ({
  id,
  name,
  status: "active",
  position,
  local_file: `/p/${id}/project.json`,
  directory: `/p/${id}`,
});

const box = (): ProjectBox => ({ id: "bx", name: "Papers", member_ids: ["p2", "p1"], position: 5 });

const preview = (id: string): ExportPreview => ({
  projectId: id,
  name: id,
  remote: false,
  directory: `/p/${id}`,
  directoryMissing: false,
  mirror: null,
  mirrorMissing: false,
  files: 10,
  bytes: 4 * MB,
  gitFiles: 0,
  gitBytes: 0,
  rebuildableFiles: 0,
  rebuildableBytes: 0,
  rebuildableDirs: [],
  skipped: 0,
  agentHistoryFiles: 0,
  agentHistoryBytes: 0,
  tabs: 1,
  boxNames: ["Papers"],
  suggestedFileName: `${id}.bundle`,
});

const boxPreview: BoxExportPreview = {
  boxId: "bx",
  name: "Papers",
  memberIds: ["p2", "p1"],
  hasFolder: true,
  folderFiles: 7,
  folderBytes: 3 * MB,
  tabs: 2,
  agentHistoryFiles: 4,
  agentHistoryBytes: MB,
};

beforeEach(() => {
  cleanup();
  mockInvoke.mockReset();
  mockSave.mockReset();
  resetBoxSlice();
  useRemoteStatusStore.setState({ byProject: {} });
  useProjectsStore.setState({ projects: [proj("p1", "Alpha"), proj("p2", "Beta", 20), proj("p3", "Gamma", 30)], activeId: null, loaded: true });
  useBoxesStore.setState({ boxes: [box()], loaded: true });
});

function exportInvokes() {
  mockInvoke.mockImplementation((cmd: string, args: { projectId?: string }) => {
    if (cmd === "preview_project_export") return Promise.resolve(preview(args.projectId!));
    if (cmd === "preview_box_export") return Promise.resolve(boxPreview);
    if (cmd === "export_project_set") {
      return Promise.resolve({
        path: "/media/stick/set",
        bytes: 9 * MB,
        members: [],
        box: { name: "Papers", files: 11, skippedCount: 1, skipped: [], error: null },
      });
    }
    return Promise.resolve(null);
  });
}

describe("Export box… from the box pill's menu", () => {
  it("opens the export dialog in box mode with the members ticked and sends boxId", async () => {
    exportInvokes();
    mockSave.mockResolvedValue("/media/stick/set");
    let container!: HTMLElement;
    await act(async () => {
      ({ container } = render(<ProjectSwitcher open={true} />));
    });
    await act(async () => {
      fireEvent.contextMenu(container.querySelector(".box-scope-pill")!);
    });
    const entry = [...document.querySelectorAll(".box-pill-menu button")].find((b) =>
      b.textContent?.includes("Export box…"),
    ) as HTMLElement;
    expect(entry).toBeTruthy();
    // It sits above Dissolve.
    const labels = [...document.querySelectorAll(".box-pill-menu button")].map((b) => b.textContent ?? "");
    expect(labels.findIndex((l) => l.includes("Export box…"))).toBeLessThan(
      labels.findIndex((l) => l.includes("Dissolve box…")),
    );
    await act(async () => {
      fireEvent.click(entry);
    });

    const dialog = await screen.findByRole("dialog", { name: "Export box “Papers”" });
    expect((within(dialog).getByRole("checkbox", { name: "Alpha" }) as HTMLInputElement).checked).toBe(true);
    expect((within(dialog).getByRole("checkbox", { name: "Beta" }) as HTMLInputElement).checked).toBe(true);
    expect((within(dialog).getByRole("checkbox", { name: "Gamma" }) as HTMLInputElement).checked).toBe(false);
    await vi.waitFor(() => expect(within(dialog).getByText(/7 files, 3\.0 MB/)).toBeTruthy());

    await vi.waitFor(() =>
      expect((within(dialog).getByRole("button", { name: /^Export/ }) as HTMLButtonElement).disabled).toBe(false),
    );
    await act(async () => {
      await userEvent.click(within(dialog).getByRole("button", { name: /^Export/ }));
    });
    const call = mockInvoke.mock.calls.find(([cmd]) => cmd === "export_project_set")!;
    const req = (call[1] as { req: { boxId: string; projectIds: string[] } }).req;
    expect(req.boxId).toBe("bx");
    // The box's own member order.
    expect(req.projectIds).toEqual(["p2", "p1"]);
    expect(within(dialog).getByText(/11 files, 1 left out/)).toBeTruthy();
  });
});

describe("box mode of the export dialog", () => {
  it("dims each box part while its switch is off and counts what travels", async () => {
    exportInvokes();
    await act(async () => {
      render(<ProjectSetExportDialog boxId="bx" onClose={() => {}} />);
    });
    await vi.waitFor(() => expect(screen.getByText(/7 files, 3\.0 MB/)).toBeTruthy());
    const row = (label: string) => screen.getByText(label).closest(".big-folder-row") as HTMLElement;
    // Conversations are off by default, the other two parts are on.
    expect(row("Box folder").style.opacity).toBe("");
    expect(row("Box tabs").style.opacity).toBe("");
    expect(row("Box agent conversations").style.opacity).toBe("0.5");
    await act(async () => {
      await userEvent.click(screen.getByRole("checkbox", { name: "Project files" }));
    });
    expect(row("Box folder").style.opacity).toBe("0.5");

    expect(boxPartBytes(boxPreview, { includeFiles: true, includeAgentHistory: false })).toBe(3 * MB);
    expect(boxPartBytes(boxPreview, { includeFiles: false, includeAgentHistory: true })).toBe(MB);
  });

  it("without boxId is the plain dialog: no box section and no boxId sent", async () => {
    exportInvokes();
    mockSave.mockResolvedValue("/media/stick/set");
    await act(async () => {
      render(<ProjectSetExportDialog onClose={() => {}} />);
    });
    expect(screen.queryByText("Box folder")).toBeNull();
    await act(async () => {
      await userEvent.click(screen.getByRole("checkbox", { name: "Alpha" }));
    });
    await vi.waitFor(() =>
      expect((screen.getByRole("button", { name: /^Export/ }) as HTMLButtonElement).disabled).toBe(false),
    );
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: /^Export/ }));
    });
    const call = mockInvoke.mock.calls.find(([cmd]) => cmd === "export_project_set")!;
    expect("boxId" in (call[1] as { req: object }).req).toBe(false);
    expect(mockInvoke.mock.calls.some(([cmd]) => cmd === "preview_box_export")).toBe(false);
  });
});

describe("box row of the set import dialog", () => {
  const info = (file: string, name: string): BundleInfo => ({
    path: "/media/stick/set",
    member: file,
    format: 1,
    appVersion: "0.2.57",
    exportedAt: "2026-11-03T10:00:00+00:00",
    projectId: file,
    name,
    remote: false,
    description: null,
    gitType: null,
    directory: null,
    mirror: null,
    contents: { dir: true, state: false, mirror: false, gitHistory: true, rebuildableSkipped: true, files: 3, bytes: MB },
    tabs: 1,
    boxNames: ["Papers"],
    timeDays: 0,
    idInUse: false,
    suggestedParent: "/x",
  });

  const boxInfo = (over: Partial<NonNullable<SetInfo["box"]>> = {}): NonNullable<SetInfo["box"]> => ({
    name: "Papers",
    color: "#336699",
    members: ["projects/01-a", "projects/02-b"],
    contents: { folder: true, session: true, agentHistory: false, files: 7, bytes: MB, skipped: 0 },
    tabs: 2,
    existingBoxId: null,
    error: null,
    ...over,
  });

  const setWith = (b: SetInfo["box"]): SetInfo => ({
    path: "/media/stick/set",
    appVersion: "0.2.57",
    exportedAt: "2026-11-03T10:00:00+00:00",
    members: [
      { member: "projects/01-a", info: info("projects/01-a", "Alpha") },
      { member: "projects/02-b", info: info("projects/02-b", "Beta") },
    ],
    suggestedParent: "/home/me/projects",
    suggestedMirrorParent: "/home/me/ssh",
    box: b,
  });

  const boxResult = (over: Partial<ImportBoxResult> = {}): ImportBoxResult => ({
    box: { id: "new-box", name: "Papers", member_ids: ["n1"], position: 6 },
    joinedExisting: false,
    folder: "/home/me/boxes/papers",
    files: 7,
    tabsRestored: 2,
    tabsDowngraded: 1,
    agentFiles: 0,
    notes: ["sessionSanitized", "somethingNew"],
    ...over,
  });

  function importInvokes(boxAnswer: ImportBoxResult | Error = boxResult()) {
    mockInvoke.mockImplementation((cmd: string, args: { req?: { member?: string } }) => {
      if (cmd === "import_project_export") {
        const id = args.req!.member === "projects/01-a" ? "n1" : "n2";
        if (args.req!.member === "projects/02-b" && failBeta) return Promise.reject("disk full");
        return Promise.resolve({
          entry: proj(id, id),
          directory: `/home/me/projects/${id}`,
          files: 3,
          tabsRestored: 1,
          tabsDowngraded: 0,
          newId: false,
          boxesJoined: [],
          boxesMissing: ["Papers"],
          agentFiles: 0,
          notes: [],
        });
      }
      if (cmd === "import_box_from_set") {
        return boxAnswer instanceof Error ? Promise.reject(boxAnswer.message) : Promise.resolve(boxAnswer);
      }
      return Promise.resolve(null);
    });
  }
  let failBeta = false;
  beforeEach(() => {
    failBeta = false;
  });

  it("creates the box after the members landed, with the ids they landed under", async () => {
    importInvokes();
    const load = vi.fn().mockResolvedValue(undefined);
    useBoxesStore.setState({ load } as never);
    failBeta = true;
    await act(async () => {
      render(<ProjectSetImportDialog set={setWith(boxInfo())} onClose={() => {}} onProject={() => {}} />);
    });
    const row = screen.getByRole("checkbox", { name: "Create box “Papers” with these projects" }) as HTMLInputElement;
    expect(row.checked).toBe(true);
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Import 2" }));
    });
    const order = mockInvoke.mock.calls.map(([cmd]) => cmd);
    expect(order).toEqual(["import_project_export", "import_project_export", "import_box_from_set"]);
    const req = (mockInvoke.mock.calls[2][1] as { req: object }).req;
    // Only the member that landed, under its new id.
    expect(req).toEqual({
      bundlePath: "/media/stick/set",
      members: [{ member: "projects/01-a", projectId: "n1" }],
      restoreSession: true,
      restoreAgentHistory: true,
    });
    expect(load).toHaveBeenCalled();
    expect(screen.getByText("Box “Papers” created.")).toBeTruthy();
    expect(screen.getByText("The box folder got 7 files.")).toBeTruthy();
    expect(screen.getByText(/Some box tabs named a command/)).toBeTruthy();
    // An unknown note token is shown as it is.
    expect(screen.getByText("somethingNew")).toBeTruthy();
    // The members' own "box missing" note is not shown for a box being created.
    expect(screen.queryByText(/No box here is named/)).toBeNull();
  });

  it("makes no box while its row is unticked", async () => {
    importInvokes();
    await act(async () => {
      render(<ProjectSetImportDialog set={setWith(boxInfo())} onClose={() => {}} onProject={() => {}} />);
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("checkbox", { name: /Create box/ }));
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Import 2" }));
    });
    expect(mockInvoke.mock.calls.some(([cmd]) => cmd === "import_box_from_set")).toBe(false);
  });

  it("says the projects join a box that exists here, and still sends the call", async () => {
    importInvokes(boxResult({ joinedExisting: true, folder: null, files: 0, tabsRestored: 0, tabsDowngraded: 0, notes: ["boxStateNotApplied"] }));
    await act(async () => {
      render(
        <ProjectSetImportDialog
          set={setWith(boxInfo({ existingBoxId: "have" }))}
          onClose={() => {}}
          onProject={() => {}}
        />,
      );
    });
    expect(screen.getByText(/folder, tabs and agent conversations are not applied/)).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: /Add these projects to the existing box “Papers”/ })).toBeTruthy();
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Import 2" }));
    });
    expect(mockInvoke.mock.calls.some(([cmd]) => cmd === "import_box_from_set")).toBe(true);
    expect(screen.getByText("The projects were added to the existing box “Papers”.")).toBeTruthy();
    expect(screen.getByText(/The box already existed/)).toBeTruthy();
  });

  it("disables the row of an unreadable box section and imports the projects only", async () => {
    importInvokes();
    await act(async () => {
      render(
        <ProjectSetImportDialog
          set={setWith(boxInfo({ error: "bad zip" }))}
          onClose={() => {}}
          onProject={() => {}}
        />,
      );
    });
    expect((screen.getByRole("checkbox", { name: /Create box/ }) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/bad zip/)).toBeTruthy();
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Import 2" }));
    });
    expect(mockInvoke.mock.calls.some(([cmd]) => cmd === "import_box_from_set")).toBe(false);
  });

  it("names a failed box import and keeps the projects", async () => {
    importInvokes(new Error("no room"));
    await act(async () => {
      render(<ProjectSetImportDialog set={setWith(boxInfo())} onClose={() => {}} onProject={() => {}} />);
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Import 2" }));
    });
    expect(screen.getByText("2 of 2 projects imported.")).toBeTruthy();
    expect(screen.getByText(/The box could not be created: no room/)).toBeTruthy();
  });
});
