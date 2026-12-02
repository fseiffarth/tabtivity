/**
 * New project → Remote on a cluster: where the host has workspace tooling, the
 * Details step offers the same workspace form as the HPC pipeline wizard, and the
 * chosen workspace becomes the folder the project is made in. A host without it
 * sees nothing of it; a clone (whose folder must stay empty) gets neither the link
 * layout nor the project folders.
 *
 * The SSH flow (`useRemoteSession`) is mocked at the Details step.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act, fireEvent, screen, cleanup } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn().mockResolvedValue(null) }));

const session = { host: "login.example" };
vi.mock("../../components/projects/useRemoteSession", async () => {
  const { joinRemotePath } = await import("../../lib/projects/scaffold");
  return {
    useRemoteSession: ({ kind }: { kind: "new" | "import" }) => ({
      headless: true,
      sshViaTerminal: false,
      vpnEnabled: false,
      vpnConfig: "",
      step: "details",
      remotePassword: "typed", // privacy-check: ok — test fixture
      isRemoteProject: true,
      isRemote: true,
      remoteConn: { user: "ada", host: session.host, port: null },
      winManual: false,
      setStep: () => {},
      remoteReady: true,
      remoteBrowsePath: "/home/ada",
      remoteChosenPath: "/home/ada",
      setRemoteChosenPath: () => {},
      rememberChosenPath: () => {},
      toggleRemoteProject: () => {},
      buildRemoteSpec: (safeName: string, joinName: boolean = kind === "new") => ({
        user: "ada",
        host: session.host,
        remote_path: joinName ? joinRemotePath("/home/ada", safeName) : "/home/ada",
      }),
    }),
  };
});
vi.mock("../../components/projects/RemoteProjectSection", () => ({ RemoteProjectSection: () => null }));

import { ProjectDialog } from "../../components/projects/ProjectDialog";
import { useSettingsStore } from "../../stores/settings";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore } from "../../stores/tabs";
import { useRemoteStatusStore } from "../../stores/remote/remoteStatus";
import { BRAND } from "../../lib/brand";

const SCRATCH = { id: "demo", path: "/lustre/scratch/data/ada-demo", filesystem: "scratch", remaining_days: 80 };
const FAST = { id: "demo", path: "/lustre/fast/data/ada-demo", filesystem: "fast", remaining_days: 5 };
const ANCHOR = { dir: `/home/ada/${BRAND.slug}/app`, logs_dir: `/home/ada/${BRAND.slug}/app/logs` };

let overrides: Record<string, unknown>;

function stubBackend() {
  invoke.mockImplementation((cmd: string, args?: { req?: { remote?: unknown } }) => {
    if (cmd in overrides) {
      const value = overrides[cmd];
      return value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
    }
    switch (cmd) {
      case "projects_root_dir":
        return Promise.resolve("/tmp/projects");
      case "remote_mirror_root_dir":
        return Promise.resolve("/tmp/projects-ssh");
      case "git_available":
        return Promise.resolve(true);
      case "vm_doctor":
        return Promise.resolve({ supported: true, ok: false, reasons: [] });
      case "hpc_ws_available":
        return Promise.resolve({
          available: true,
          filesystems: [{ name: "scratch", default: true }, { name: "fast", default: false }],
        });
      case "hpc_ws_list":
        return Promise.resolve([SCRATCH, FAST]);
      case "hpc_ws_anchor":
        return Promise.resolve(ANCHOR);
      case "create_project":
        return Promise.resolve({
          id: "p1",
          name: "app",
          status: "active",
          position: 0,
          local_file: "/tmp/state/remote-projects/p1/project.json",
          directory: "/tmp/state/remote-projects/p1",
          git_type: "local",
          remote: args?.req?.remote,
        });
      case "remote_project_init_host":
        return Promise.resolve({ written: [], kept: [], git: "initialized", committed: true, gitType: "local" });
      default:
        return Promise.resolve(null);
    }
  });
}

const calls = (cmd: string) => invoke.mock.calls.filter((c) => c[0] === cmd);
const created = () => calls("create_project")[0][1].req;

async function renderDialog(kind: "new" | "import" = "new") {
  const onProject = vi.fn();
  const onClose = vi.fn();
  let view!: ReturnType<typeof render>;
  const element = () => (
    <ProjectDialog
      kind={kind}
      initialImportSource={kind === "import" ? "git" : undefined}
      onClose={onClose}
      onProject={onProject}
    />
  );
  await act(async () => {
    view = render(element());
  });
  await act(async () => {
    fireEvent.change(screen.getByPlaceholderText("my-project"), { target: { value: "app" } });
  });
  return { onProject, onClose, rerender: () => act(async () => view.rerender(element())) };
}

const pick = async (path: string) => {
  await act(async () => {
    fireEvent.click(screen.getByTitle(path).closest("label")!.querySelector("input")!);
  });
};
const tick = async (label: string) => {
  await act(async () => {
    fireEvent.click(screen.getByLabelText(label));
  });
};
const click = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};
const FOLDERS = "Create data/ and results/ in the project folder on the host";

describe("ProjectDialog · cluster workspace", () => {
  beforeEach(() => {
    localStorage.clear(); // ProjectDialog reopens on its last answers (projectDialogMemory)
    invoke.mockReset();
    overrides = {};
    session.host = "login.example";
    stubBackend();
    useSettingsStore.setState({ settings: { git_token: "", git_profile_url: "" } } as never);
    useProjectsStore.setState({ projects: [], activeId: null, loaded: true });
    useRemoteStatusStore.setState({ byProject: {}, byHost: {} });
    useTabsStore.getState().addTab = vi.fn() as never;
  });
  afterEach(() => cleanup());

  it("a host without the tooling shows nothing of it and gets nothing set up", async () => {
    overrides.hpc_ws_available = { available: false, filesystems: [] };
    await renderDialog();
    expect(screen.queryByText(/Cluster workspace/)).toBeNull();
    await click("Create");
    expect(created().remote.remote_path).toBe("/home/ada/app");
    for (const cmd of ["hpc_scratch_candidates", "hpc_ws_anchor", "set_project_hpc", "ssh_mkdir"]) {
      expect(calls(cmd)).toEqual([]);
    }
  });

  it("offered, but nothing chosen: the project goes to the browsed folder", async () => {
    await renderDialog();
    expect(screen.getByText(/Cluster workspace/)).toBeTruthy();
    await click("Create");
    expect(created().remote.remote_path).toBe("/home/ada/app");
    expect(calls("hpc_ws_anchor")).toEqual([]);
    expect(calls("set_project_hpc")).toEqual([]);
  });

  it("a chosen workspace holds the project, and the project records it", async () => {
    const { onProject, onClose } = await renderDialog();
    await pick(FAST.path);
    // Two workspaces of one name: only the one that was clicked is picked.
    const radios = [...document.querySelectorAll<HTMLInputElement>("input[name=hpc-ws-pick]")];
    expect(radios.map((r) => r.checked)).toEqual([false, false, true]);
    await click("Create");
    expect(created().remote.remote_path).toBe(`${FAST.path}/app`);
    const hpc = {
      workspace_id: "demo",
      workspace_path: FAST.path,
      filesystem: "fast",
      anchor_dir: ANCHOR.dir,
      anchor_rel: `${BRAND.slug}/app`,
      logs_dir: ANCHOR.logs_dir,
    };
    expect(calls("set_project_hpc")).toEqual([["set_project_hpc", { projectId: "p1", hpc }]]);
    expect(onProject.mock.calls[0][0].hpc).toEqual(hpc);
    expect(calls("ssh_mkdir")).toEqual([]);
    expect(onClose).toHaveBeenCalled();
  });

  it("a pick can be undone", async () => {
    await renderDialog();
    await pick(SCRATCH.path);
    await pick("/home/ada");
    await click("Create");
    expect(created().remote.remote_path).toBe("/home/ada/app");
  });

  it("allocates with the fields as typed and takes the new workspace", async () => {
    overrides.hpc_ws_allocate = { id: "app", path: "/lustre/scratch/data/ada-app" };
    await renderDialog();
    await act(async () => {
      fireEvent.change(screen.getByDisplayValue("30"), { target: { value: "90" } });
    });
    await click("Allocate workspace");
    expect(calls("hpc_ws_allocate")[0][1].req).toEqual({
      id: "app",
      days: 90,
      filesystem: "scratch",
      mail: undefined,
      reminderDays: 7,
    });
    await click("Create");
    expect(created().remote.remote_path).toBe("/lustre/scratch/data/ada-app/app");
  });

  it("Create waits for an allocation in flight", async () => {
    let land!: (ws: unknown) => void;
    overrides.hpc_ws_allocate = new Promise((resolve) => {
      land = resolve;
    });
    await renderDialog();
    await click("Allocate workspace");
    expect((screen.getByRole("button", { name: "Create" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => land({ id: "app", path: "/lustre/scratch/data/ada-app" }));
    expect((screen.getByRole("button", { name: "Create" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("makes data/ and results/ only when ticked", async () => {
    await renderDialog();
    await pick(SCRATCH.path);
    expect((screen.getByLabelText(FOLDERS) as HTMLInputElement).checked).toBe(false);
    await tick(FOLDERS);
    await click("Create");
    expect(calls("ssh_mkdir").map((c) => c[1].path)).toEqual([
      `${SCRATCH.path}/app/data`,
      `${SCRATCH.path}/app/results`,
    ]);
    expect(calls("ssh_mkdir")[0][1]).toMatchObject({ user: "ada", host: "login.example", password: "typed" }); // privacy-check: ok — test fixture
  });

  it("the link layout keeps the project in the browsed folder and drops the folders box", async () => {
    overrides.hpc_ws_link = "/home/ada/app/data";
    await renderDialog();
    await pick(SCRATCH.path);
    await act(async () => {
      fireEvent.click(document.querySelectorAll("input[name=hpc-ws-layout]")[1]);
    });
    expect(screen.queryByLabelText(FOLDERS)).toBeNull();
    await click("Create");
    expect(created().remote.remote_path).toBe("/home/ada/app");
    expect(calls("ssh_mkdir").map((c) => c[1].path)).toEqual(["/home/ada/app"]);
    expect(calls("hpc_ws_link")[0][1]).toMatchObject({ workspacePath: SCRATCH.path, linkName: "data" });
  });

  it("a clone's folder stays empty: no link layout, no folders", async () => {
    await renderDialog("import");
    await act(async () => {
      const label = [...document.querySelectorAll("label.toggle-card")].find((el) =>
        el.textContent?.startsWith("Keep a local copy"),
      )!;
      fireEvent.click(label.querySelector("input")!);
    });
    await pick(SCRATCH.path);
    expect(document.querySelector("input[name=hpc-ws-layout]")).toBeNull();
    expect(screen.queryByLabelText(FOLDERS)).toBeNull();
    // Remote-only: the workspace holds the only copy.
    expect(screen.getByText(/the only copy of it is deleted/)).toBeTruthy();
  });

  it("an import of an existing host folder is not asked", async () => {
    await renderDialog("import");
    expect(calls("hpc_ws_available")).toEqual([]);
  });

  it("a workspace picked on one host is not carried to another", async () => {
    const { rerender } = await renderDialog();
    await pick(SCRATCH.path);
    session.host = "other.example";
    overrides.hpc_ws_list = [];
    await rerender();
    await click("Create");
    expect(created().remote).toMatchObject({ host: "other.example", remote_path: "/home/ada/app" });
    expect(calls("set_project_hpc")).toEqual([]);
  });

  it("a failed home folder is said, and the workspace is recorded all the same", async () => {
    overrides.hpc_ws_anchor = new Error("quota exceeded");
    const { onProject } = await renderDialog();
    await pick(SCRATCH.path);
    await click("Create");
    expect(screen.getByText(/quota exceeded/)).toBeTruthy();
    expect(onProject).toHaveBeenCalledTimes(1);
    expect(calls("set_project_hpc")[0][1].hpc).toMatchObject({ workspace_id: "demo", workspace_path: SCRATCH.path });
  });
});
