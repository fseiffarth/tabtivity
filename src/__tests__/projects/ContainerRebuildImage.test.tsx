import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, act, fireEvent, screen, cleanup } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ startDragging: () => Promise.resolve() }),
}));

import { RebuildImageButton } from "../../components/projects/RebuildImageButton";
import { ProjectSwitcher } from "../../components/layout/ProjectSwitcher";
import { useProjectsStore } from "../../stores/projects";
import { useBoxesStore } from "../../stores/boxes";

const click = () =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Rebuild image" }));
  });

describe("Rebuild image", () => {
  beforeEach(() => {
    cleanup();
    invoke.mockReset();
  });

  it("is busy while building and then says when the image is used", async () => {
    let finish = () => {};
    invoke.mockReturnValue(new Promise<void>((resolve) => (finish = () => resolve())));
    render(<RebuildImageButton projectId="p1" />);
    await click();
    expect(invoke).toHaveBeenCalledWith("sandbox_rebuild_image", { projectId: "p1" });
    expect((screen.getByRole("button", { name: "Rebuilding image…" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => finish());
    expect(screen.getByRole("status").textContent).toContain("next time the container starts");
  });

  it("shows the backend's message and can be retried", async () => {
    invoke.mockRejectedValue("docker build failed");
    render(<RebuildImageButton projectId="p1" />);
    await click();
    expect(screen.getByText(/docker build failed/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Rebuild image" }) as HTMLButtonElement).disabled).toBe(false);
  });
});

/** Container settings, opened from the pill menu. */
async function openSettings(sandbox: { enabled: boolean; dockerfile?: string; image?: string }) {
  invoke.mockImplementation((cmd: string) =>
    Promise.resolve(["list_project_endings", "get_opened_windows", "detect_project_ides"].includes(cmd) ? [] : null),
  );
  useBoxesStore.setState({ boxes: [] });
  useProjectsStore.setState({
    projects: [
      {
        id: "p1",
        name: "Py",
        status: "active",
        position: 0,
        local_file: "/tmp/p1/project.json",
        directory: "/tmp/p1",
        git_type: "local",
        sandbox,
      },
    ],
    activeId: "p1",
    loaded: true,
  });
  let container: HTMLElement;
  await act(async () => {
    ({ container } = render(<ProjectSwitcher open />));
  });
  await act(async () => {
    fireEvent.contextMenu(container!.querySelector(".project-pill")!);
  });
  await act(async () => {
    fireEvent.click(screen.getByText("Container settings…"));
  });
}

describe("Container settings", () => {
  beforeEach(() => {
    cleanup();
    invoke.mockReset();
  });

  it("offers Rebuild image for a Dockerfile spec", async () => {
    await openSettings({ enabled: true, dockerfile: "Dockerfile" });
    expect(screen.getByRole("button", { name: "Rebuild image" })).toBeTruthy();
  });

  it("does not for a plain image", async () => {
    await openSettings({ enabled: true, image: "node:22" });
    expect(screen.getByText("Py — Container settings")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Rebuild image" })).toBeNull();
  });
});
