/**
 * Where a new or imported project runs: Local by default (never the VM), the
 * message with each offered option's pros and cons, and a VM whose first boot
 * fails leaving nothing hidden behind.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, act, fireEvent, screen, cleanup, within } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn().mockResolvedValue(null),
  confirm: vi.fn().mockResolvedValue(false),
  message: vi.fn().mockResolvedValue(null),
}));

import { ProjectDialog } from "../../components/projects/ProjectDialog";
import { writeProjectDialogMemory } from "../../components/projects/projectDialogMemory";
import { useSettingsStore } from "../../stores/settings";
import { useProjectsStore } from "../../stores/projects";
import type { ProjectEntry } from "../../types";

type Discard = "removed" | "kept" | "throws";

function stubBackend({ vmOk = true, boot = true, discard = "removed" as Discard } = {}) {
  invoke.mockImplementation((cmd: string, args?: { req?: { name?: string } }) => {
    switch (cmd) {
      case "projects_root_dir":
        return Promise.resolve("/tmp/projects");
      case "remote_mirror_root_dir":
        return Promise.resolve("/tmp/projects-ssh");
      case "git_available":
        return Promise.resolve(true);
      case "vm_doctor":
        return Promise.resolve({ ok: vmOk, supported: true, base_image_ready: true, reasons: [] });
      case "project_folder_exists":
        return Promise.resolve(false);
      case "create_project":
        return Promise.resolve({ id: "p1", name: args?.req?.name, directory: "" } as ProjectEntry);
      case "vm_boot":
        return boot ? Promise.resolve(null) : Promise.reject("qemu would not start");
      case "vm_discard_failed":
        return discard === "throws" ? Promise.reject("busy") : Promise.resolve(discard === "removed");
      default:
        return Promise.resolve(null);
    }
  });
}

const onClose = vi.fn();

async function open(kind: "new" | "import", onProject: (p: ProjectEntry) => void = () => {}) {
  await act(async () => {
    render(<ProjectDialog kind={kind} onClose={onClose} onProject={onProject} />);
  });
}

const tierTrigger = () => screen.getByText("Where this project runs").closest("label")!.querySelector("button")!;

async function pick(option: string) {
  await act(async () => {
    fireEvent.click(tierTrigger());
  });
  await act(async () => {
    const found = screen.getByRole("option", { name: option });
    fireEvent.mouseDown(found);
    fireEvent.click(found);
  });
}

const VM_OPTION = "Inside a virtual machine (strongest isolation)";

/** The options of one part of the guide, in document order. */
const optionsIn = (root: Element) =>
  [...root.querySelectorAll("[data-option]")].map((el) => el.getAttribute("data-option"));
const guide = () => screen.getByTestId("project-tier-guide");
const compared = () => optionsIn(guide().querySelector("details")!);
const selected = () => optionsIn(screen.getByTestId("project-tier-selected"));

async function createVm(onProject: (p: ProjectEntry) => void) {
  await open("new", onProject);
  await act(async () => {
    fireEvent.change(screen.getByPlaceholderText("my-project"), { target: { value: "boxed" } });
  });
  await pick(VM_OPTION);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
  });
}

const called = (name: string) => invoke.mock.calls.some((c) => c[0] === name);

describe("Where this project runs", () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    invoke.mockReset();
    onClose.mockReset();
    useSettingsStore.setState({ settings: { git_token: "", git_profile_url: "" } } as never);
    useProjectsStore.setState({ projects: [], activeId: null, loaded: true });
  });

  it.each(["new", "import"] as const)("%s starts on this computer though the VM doctor passes", async (kind) => {
    stubBackend();
    await open(kind);
    expect(tierTrigger().textContent).toContain("On this computer");
    expect(selected()).toEqual(["local"]);
  });

  it("does not reopen on a remembered VM pick", async () => {
    stubBackend();
    writeProjectDialogMemory("new", { tierChoice: "vm" });
    await open("new");
    expect(tierTrigger().textContent).toContain("On this computer");
  });

  it("lists the offered options with pros and cons, the VM last", async () => {
    stubBackend();
    await open("new");
    expect(guide().textContent).toContain("All agent CLIs can be used by default.");
    expect(guide().textContent).toContain(
      "choose one of these instead: Local models only, Docker container, Virtual machine.",
    );
    expect(compared()).toEqual(["local", "localOnly", "container", "vm"]);
    for (const option of guide().querySelector("details")!.querySelectorAll("[data-option]")) {
      const lists = within(option as HTMLElement).getAllByRole("list", { hidden: true });
      expect(lists.map((l) => l.getAttribute("aria-label")!.split(": ")[1])).toEqual(["Pros", "Cons"]);
      for (const list of lists) expect(list.children.length).toBeGreaterThan(0);
    }
  });

  it("names no virtual machine when the dialog does not offer one", async () => {
    stubBackend({ vmOk: false });
    await open("new");
    expect(compared()).toEqual(["local", "localOnly", "container"]);
    expect(guide().textContent).not.toContain("Virtual machine");
  });

  it("shows the picked VM's points, disk use included, and drops Local models only there", async () => {
    stubBackend();
    await open("new");
    await pick(VM_OPTION);
    expect(selected()).toEqual(["vm"]);
    expect(screen.getByTestId("project-tier-selected").textContent).toContain("up to 32 GB per project");
    expect(compared()).toEqual(["local", "container", "vm"]);
  });

  it("removes a VM project whose first boot failed and shows the boot error", async () => {
    stubBackend({ boot: false });
    const onProject = vi.fn();
    await createVm(onProject);
    expect(invoke).toHaveBeenCalledWith("vm_discard_failed", { projectId: "p1" });
    expect(onProject).not.toHaveBeenCalled();
    expect(screen.getByText(/qemu would not start/)).toBeTruthy();
  });

  it.each(["kept", "throws"] as const)("lists the project, says why and closes when the discard %s", async (discard) => {
    stubBackend({ boot: false, discard });
    const onProject = vi.fn();
    await createVm(onProject);
    expect(onProject).toHaveBeenCalledTimes(1);
    const box = screen.getByText("The VM did not start").closest('[role="dialog"], [role="alertdialog"]') as HTMLElement;
    const said = box.textContent!;
    expect(said).toContain("qemu would not start");
    expect(said).toContain("boxed was kept");
    expect(said.includes("busy")).toBe(discard === "throws");
    // Creating again from the same dialog would make a second VM.
    await act(async () => {
      fireEvent.click(within(box).getAllByRole("button").slice(-1)[0]);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("cannot be closed while the VM boots, so a failure is always seen", async () => {
    stubBackend();
    const answered = invoke.getMockImplementation()!;
    let fail: (e: string) => void = () => {};
    invoke.mockImplementation((cmd: string, args?: never) =>
      cmd === "vm_boot" ? new Promise((_, reject) => { fail = reject; }) : answered(cmd, args),
    );
    await createVm(vi.fn());
    const leave = () => ["Close", "Cancel"].map((name) => screen.getByRole<HTMLButtonElement>("button", { name }).disabled);
    expect(leave()).toEqual([true, true]);
    await act(async () => {
      fail("qemu would not start");
    });
    expect(leave()).toEqual([false, false]);
    expect(screen.getByText(/qemu would not start/)).toBeTruthy();
  });

  it("brings a closed draft back with its Docker pick", async () => {
    stubBackend();
    await open("import");
    await pick("In a Docker container");
    expect(selected()).toEqual(["container"]);
    cleanup();
    // A closed draft comes back as it was.
    await open("import");
    expect(selected()).toEqual(["container"]);
  });

  it("never discards after a successful boot", async () => {
    stubBackend();
    const onProject = vi.fn(() => {
      throw new Error("later step failed");
    });
    await createVm(onProject);
    expect(called("vm_boot")).toBe(true);
    expect(called("vm_discard_failed")).toBe(false);
  });
});
