/**
 * "Send to project" while a large copy runs: the bar follows this copy's own
 * `import-progress` events, and the window says closing it stops nothing.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
let onProgress: (e: { payload: Record<string, unknown> }) => void = () => {};
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (name: string, handler: typeof onProgress) => {
    if (name === "import-progress") onProgress = handler;
    return Promise.resolve(() => {});
  },
  emit: vi.fn(),
}));

import { SendToProjectDialog } from "../../components/files/SendToProjectDialog";
import { useProjectsStore } from "../../stores/projects";
import type { ProjectEntry } from "../../types";

describe("SendToProjectDialog", () => {
  beforeEach(() => {
    localStorage.clear();
    invoke.mockReset();
    useProjectsStore.setState({
      projects: [{ id: "p1", name: "Boardgames", status: "active", directory: "/games" } as unknown as ProjectEntry],
    });
  });

  it("shows this copy's progress and finishes on the copy's result", async () => {
    let land: (rel: string) => void = () => {};
    invoke.mockImplementation((cmd: string) =>
      cmd === "import_external_file" ? new Promise((resolve) => (land = resolve)) : Promise.resolve([]),
    );
    render(<SendToProjectDialog source={{ path: "/src/BoardGame", name: "BoardGame", isDir: true }} onClose={() => {}} />);
    fireEvent.click(screen.getByText("Boardgames"));
    fireEvent.click(await screen.findByText("Copy here"));

    const bar = screen.getByRole("progressbar");
    expect(bar.getAttribute("aria-valuenow")).toBeNull();
    const { progressId } = invoke.mock.calls.find(([cmd]) => cmd === "import_external_file")![1];
    const at = { filesDone: 3, filesTotal: 12, bytesDone: 256 * 1024 ** 2, bytesTotal: 1024 ** 3 };

    act(() => onProgress({ payload: { id: "another copy", ...at } }));
    expect(bar.getAttribute("aria-valuenow")).toBeNull();
    act(() => onProgress({ payload: { id: progressId, ...at } }));
    expect(bar.getAttribute("aria-valuenow")).toBe("25");
    expect(screen.getByText(/256\.0 MB of 1\.0 GB · 3 of 12 files/)).toBeTruthy();
    expect(screen.queryByText("Cancel")).toBeNull();

    await act(async () => land("BoardGame"));
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByText("Copied")).toBeTruthy();
  });

  it("stops the running copy and offers it again", async () => {
    let fail: (reason: string) => void = () => {};
    invoke.mockImplementation((cmd: string) =>
      cmd === "import_external_file" ? new Promise((_, reject) => (fail = reject)) : Promise.resolve([]),
    );
    render(<SendToProjectDialog source={{ path: "/src/BoardGame", name: "BoardGame", isDir: true }} onClose={() => {}} />);
    fireEvent.click(screen.getByText("Boardgames"));
    fireEvent.click(await screen.findByText("Copy here"));
    const { progressId } = invoke.mock.calls.find(([cmd]) => cmd === "import_external_file")![1];

    fireEvent.click(screen.getByText("Stop"));
    expect(invoke).toHaveBeenCalledWith("import_cancel", { progressId });
    expect((screen.getByText("Stopping…") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => fail("the copy was stopped"));
    expect(screen.getByText("Copy stopped.")).toBeTruthy();
    expect(screen.queryByText(/the copy was stopped/)).toBeNull();
    expect(screen.getByText("Copy here")).toBeTruthy();
  });
});
