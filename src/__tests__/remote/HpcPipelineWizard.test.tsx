/**
 * The HPC pipeline wizard on a cluster: SLURM on the host suggests the HPC tag (the
 * user's click sets it, finding a scheduler never does), and the job script lands in
 * the local copy as well as on the host.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn().mockResolvedValue(null) }));
vi.mock("../../components/projects/useRemoteSession", () => ({
  useRemoteSession: () => ({
    isRemoteProject: true,
    isRemote: true,
    remoteConn: { user: "ada", host: "login.example", port: null },
    toggleRemoteProject: () => {},
    remoteBrowsePath: "/home/ada",
    remoteChosenPath: "/home/ada",
    setRemoteChosenPath: () => {},
    rememberChosenPath: () => {},
    remotePassword: "", // privacy-check: ok — test fixture
    buildRemoteSpec: (name: string) => ({ user: "ada", host: "login.example", remote_path: `/home/ada/${name}` }),
  }),
}));
vi.mock("../../components/projects/RemoteProjectSection", () => ({
  RemoteProjectSection: ({ onUseThisFolder }: { onUseThisFolder: () => void }) => (
    <button onClick={onUseThisFolder}>use folder</button>
  ),
}));

import { HpcPipelineWizardHost } from "../../components/projects/HpcPipelineWizard";
import { useHpcPipelineStore } from "../../stores/remote/hpc/hpcPipeline";
import { useGlobalMachinesStore } from "../../stores/remote/globalMachines";
import { useProjectsStore } from "../../stores/projects";
import { useSettingsStore } from "../../stores/settings";
import { useTabsStore } from "../../stores/tabs";

const MIRROR = "/tmp/projects-ssh/app";
let slurm: boolean;
let mirrorWrite: () => Promise<unknown>;

const click = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};
const calls = (cmd: string) => invoke.mock.calls.filter((c) => c[0] === cmd);

async function toProjectStep() {
  await act(async () => {
    render(<HpcPipelineWizardHost />);
  });
  await click("use folder");
}

describe("HpcPipelineWizard", () => {
  beforeEach(() => {
    slurm = true;
    mirrorWrite = () => Promise.resolve(null);
    invoke.mockReset();
    invoke.mockImplementation((cmd: string, args?: { req?: { remote?: unknown } }) => {
      switch (cmd) {
        case "hpc_ws_available":
          return Promise.resolve({ available: false, slurm, filesystems: [] });
        case "hpc_scratch_candidates":
          return Promise.resolve([]);
        case "remote_mirror_root_dir":
          return Promise.resolve("/tmp/projects-ssh");
        case "projects_root_dir":
          return Promise.resolve("/tmp/projects");
        case "create_project":
          return Promise.resolve({
            id: "p1", name: "app", status: "active", position: 0, git_type: "local",
            local_file: "/tmp/state/p1/project.json", directory: "/tmp/state/p1",
            mirror: MIRROR, remote: args?.req?.remote,
          });
        case "write_file_bytes":
          return mirrorWrite();
        case "slurm_submit":
          return Promise.resolve({ job_id: "7", out_file: "/o", err_file: "", work_dir: "/home/ada/app" });
        default:
          return Promise.resolve(null);
      }
    });
    useSettingsStore.setState({ settings: {} as never });
    useGlobalMachinesStore.setState({ register: vi.fn().mockResolvedValue(undefined) } as never);
    useProjectsStore.setState({ projects: [], activeId: null, loaded: true, addProject: vi.fn().mockResolvedValue(undefined) } as never);
    useTabsStore.getState().addTab = vi.fn() as never;
    useHpcPipelineStore.setState({ open: true });
  });
  afterEach(() => cleanup());

  it("suggests the tag where SLURM is, and sets it only on the user's click", async () => {
    const updateSettings = vi.fn().mockResolvedValue(undefined);
    useSettingsStore.setState({ updateSettings } as never);
    await toProjectStep();
    expect(screen.getByText(/probably a shared cluster/)).toBeTruthy();
    expect(updateSettings).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByLabelText(/HPC cluster \(login node\)/));
    });
    expect(updateSettings).toHaveBeenCalledTimes(1);
    expect(updateSettings.mock.calls[0][0].hpc_hosts).toEqual({ "ada@login.example:22": true });
  });

  it("no SLURM, no suggestion; a tagged host needs none", async () => {
    slurm = false;
    await toProjectStep();
    expect(screen.queryByText(/probably a shared cluster/)).toBeNull();
    cleanup();

    slurm = true;
    useSettingsStore.setState({ settings: { hpc_hosts: { "ada@login.example:22": true } } as never });
    await toProjectStep();
    expect(screen.queryByText(/probably a shared cluster/)).toBeNull();
  });

  async function submitJob() {
    await toProjectStep();
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText("my-experiment"), { target: { value: "app" } });
    });
    await click("Next");
    await click("Create project");
    await click("Skip");
    await click("Submit job");
  }

  it("writes the same script to the host and to the local copy, then submits", async () => {
    await submitJob();
    const host = calls("write_file_text")[0][1];
    expect(host.path).toBe("/home/ada/app/job.slurm");
    const [, bytes, opts] = calls("write_file_bytes")[0];
    expect(new TextDecoder().decode(bytes)).toBe(host.content);
    expect(Object.values(opts.headers as Record<string, string>)).toContain(encodeURIComponent(`${MIRROR}/job.slurm`));
    expect(calls("slurm_submit")[0][1].scriptRel).toBe("/home/ada/app/job.slurm");
    // Nothing is committed for the user.
    expect(invoke.mock.calls.some(([cmd]) => String(cmd).startsWith("git_commit"))).toBe(false);
  });

  it("a local copy that cannot be written is said, and the job still goes", async () => {
    mirrorWrite = () => Promise.reject("read-only");
    await submitJob();
    expect(calls("slurm_submit")).toHaveLength(1);
    expect(screen.getByText(/could not be written to the local copy: read-only/)).toBeTruthy();
  });
});
