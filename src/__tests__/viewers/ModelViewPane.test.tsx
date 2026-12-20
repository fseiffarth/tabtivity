/**
 * `FileViewerPane` dispatches `viewer="model"` to the lazy `ModelView`, reads
 * the bytes (never the text) of the file, and routes by the file's extension.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { warmFileViewer } from "../helpers/warmViewer";

const h = vi.hoisted(() => ({ mockInvoke: vi.fn(), parse: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.mockInvoke }));
vi.mock("../../stores/windows", () => ({
  useWindowsStore: { getState: () => ({ openFile: () => Promise.resolve() }) },
}));
vi.mock("../../stores/settings", () => ({
  useSettingsStore: (sel: (s: unknown) => unknown) => sel({ settings: { viewer_prefs: {} } }),
}));
vi.mock("../../../shared/model3d", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../shared/model3d")>();
  class FakeStage {
    mode = "smooth";
    upAxis = "y";
    show = () => ({ triangles: 12, vertices: 8, size: [1, 2, 3] });
    fit = () => {};
    setActive = () => {};
    setInteractive = () => {};
    setMeasuring = () => {};
    dispose = () => {};
  }
  return { ...actual, ModelStage: FakeStage, parseModel: h.parse };
});

warmFileViewer();

describe("FileViewerPane model dispatch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.parse.mockImplementation(() => Promise.resolve({ format: "glb", object: {}, dispose: () => {} }));
    h.mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "read_file_bytes") return Promise.resolve([1, 2, 3]);
      if (cmd === "file_size") return Promise.resolve(100);
      if (cmd === "file_mtime") return Promise.resolve(1);
      return Promise.resolve(null);
    });
  });

  it.each([
    ["part.stl", "stl"],
    ["part.obj", "obj"],
    ["scan.ply", "ply"],
    ["scene.glb", "glb"],
  ])("renders the 3D viewer for %s and reads bytes, not text", async (name, format) => {
    const { FileViewerPane } = await import("../../components/embed/FileViewerPane");
    render(<FileViewerPane viewer="model" path={`/p/${name}`} projectId="proj" />);
    await waitFor(() => expect(screen.getByText("Fit")).toBeTruthy());
    expect(h.parse.mock.calls[0][1]).toBe(format);
    const cmds = h.mockInvoke.mock.calls.map((c) => c[0]);
    expect(cmds).toContain("read_file_bytes");
    expect(cmds).not.toContain("read_file_text");
  });
});
