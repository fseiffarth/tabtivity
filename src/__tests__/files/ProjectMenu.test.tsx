/**
 * The side panel header's one ⋯ menu (`ProjectMenu`): each row only where the
 * control it replaces was shown, the check row for hide mode, and the version
 * as the menu's last, non-button line.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act, fireEvent } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn().mockResolvedValue(null) }));

import { ProjectMenu, type ProjectMenuProps } from "../../components/files/ProjectMenu";

const PYCHARM = {
  id: "pycharm",
  family: "jetbrains",
  label: "PyCharm",
  markerPath: ".idea",
  target: "/tmp/p1",
  exec: "/usr/bin/pycharm",
  displayName: null,
  source: "path",
  overridden: false,
};

function stubIdes(ides: unknown[]) {
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "detect_project_ides") return Promise.resolve(ides);
    if (cmd === "get_opened_windows") return Promise.resolve([]);
    return Promise.resolve(null);
  });
}

async function open(props: Partial<ProjectMenuProps> = {}) {
  const onSettings = vi.fn();
  await act(async () => {
    render(<ProjectMenu projectName="Py" onSettings={onSettings} {...props} />);
  });
  await act(async () => {
    fireEvent.click(screen.getByLabelText("Project menu for Py"));
  });
  return { onSettings };
}

// A row's words, without the Untested pill some rows carry.
const rows = () =>
  [...document.querySelectorAll(".context-menu button")].map((b) => {
    const copy = b.cloneNode(true) as HTMLElement;
    copy.querySelectorAll(".untested-tag").forEach((tag) => tag.remove());
    return copy.textContent?.replace(/\s+/g, " ").trim();
  });

describe("ProjectMenu", () => {
  beforeEach(() => {
    invoke.mockReset();
    stubIdes([]);
  });

  it("a plain local project has one row: its settings", async () => {
    const { onSettings } = await open();
    expect(rows()).toEqual(["Project settings…"]);
    expect(document.querySelector(".project-menu-version")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByText("Project settings…"));
    });
    expect(onSettings).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".context-menu")).toBeNull();
  });

  it("lists Open in <IDE> for a tree with markers, and launches it", async () => {
    stubIdes([PYCHARM]);
    await open({ ideProjectId: "p1" });
    expect(rows()).toEqual(["Open in PyCharm", "Project settings…"]);
    await act(async () => {
      fireEvent.click(screen.getByText("Open in PyCharm"));
    });
    expect(invoke).toHaveBeenCalledWith("open_project_in_ide", { projectId: "p1", ideId: "pycharm" });
  });

  it("opens the phone picker at the menu's position", async () => {
    const onOpen = vi.fn();
    await open({ phone: { title: "reach", busy: false, onOpen } });
    await act(async () => {
      fireEvent.click(screen.getByText("Phone access…"));
    });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0][0]).toEqual({ x: expect.any(Number), y: expect.any(Number) });
  });

  it("Hide other projects is a check row that reads its state", async () => {
    const onToggle = vi.fn();
    await open({ solo: { on: true, onToggle } });
    const row = screen.getByRole("menuitemcheckbox", { name: /Hide other projects/ });
    expect(row.getAttribute("aria-checked")).toBe("true");
    expect(row.querySelector("svg")).not.toBeNull();
    await act(async () => {
      fireEvent.click(row);
    });
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("a remote project adds the machines hub, and Disconnect only while connected", async () => {
    const remote = { host: "lab", connected: false, disconnectTitle: "t", onMachines: vi.fn(), onDisconnect: vi.fn() };
    await open({ remote });
    expect(rows()).toEqual(["Remote machines…", "Project settings…"]);
  });

  it("offers Disconnect from <host> while connected and runs it", async () => {
    const remote = { host: "lab", connected: true, disconnectTitle: "t", onMachines: vi.fn(), onDisconnect: vi.fn() };
    await open({ remote });
    expect(rows()).toEqual(["Remote machines…", "Disconnect from lab", "Project settings…"]);
    await act(async () => {
      fireEvent.click(screen.getByText("Disconnect from lab"));
    });
    expect(remote.onDisconnect).toHaveBeenCalledTimes(1);
  });

  it("ends in the version line, which is not a button", async () => {
    await open({ version: "v1.2.3 · abc1234" });
    const footer = document.querySelector(".project-menu-version")!;
    expect(footer.textContent).toBe("v1.2.3 · abc1234");
    expect(footer.closest("button")).toBeNull();
    expect(rows()).not.toContain("v1.2.3 · abc1234");
  });
});
