/** A Finder drop: WebKit gives the page the files but no path, so the paths
 *  come from the backend, which kept them from the native drop. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { readDroppedFiles } from "../../lib/files/droppedFiles";
import { importsDrop, useImportDrop } from "../../components/files/importDrop";
import { useProjectsStore } from "../../stores/projects";
import { translateNow } from "../../lib/i18n";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../../lib/platform", async (original) => ({
  ...(await original<object>()),
  IS_LINUX: false,
  IS_MAC: true,
  PLATFORM: "macos",
}));

const transfer = (types: string[], data: Record<string, string> = {}) =>
  ({
    types,
    files: types.includes("Files") ? [{ name: "a.png", size: 3 }] : [],
    getData: (type: string) => data[type] ?? "",
  }) as unknown as DataTransfer;

let dropped: string[] = [];
const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter(([name]) => name === cmd);

beforeEach(() => {
  dropped = [];
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (cmd) =>
    cmd === "take_dropped_paths" ? dropped : cmd === "project_path_exists" ? false : undefined,
  );
  useProjectsStore.setState({ switchToast: null });
});

describe("readDroppedFiles on macOS", () => {
  it("takes the paths the native drop left", async () => {
    dropped = ["/Users/u/My Folder", "/Users/u/a.png"];
    await expect(readDroppedFiles(transfer(["Files"]))).resolves.toEqual([
      { path: "/Users/u/My Folder", size: null },
      { path: "/Users/u/a.png", size: null },
    ]);
  });

  it("asks nothing for a drag without files", () => {
    expect(readDroppedFiles(transfer(["text/plain"], { "text/plain": "hello" }))).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("is empty when the backend refuses", async () => {
    vi.mocked(invoke).mockRejectedValue(new Error("unknown command"));
    await expect(readDroppedFiles(transfer(["Files"]))).resolves.toEqual([]);
  });
});

describe("a Finder drop on Files", () => {
  function Zone() {
    const drop = useImportDrop({ projectDir: "/p", enabled: true, destRel: "src" });
    return (
      <div {...drop.handlers}>
        <div data-testid="zone" />
      </div>
    );
  }
  const dropOn = async () => {
    render(<Zone />);
    await act(async () => {
      fireEvent.drop(screen.getByTestId("zone"), { dataTransfer: transfer(["Files"]) });
      await new Promise((r) => setTimeout(r, 0));
    });
  };

  it("imports files and folders into the open folder", async () => {
    dropped = ["/Users/u/My Folder", "/Users/u/a.png"];
    await dropOn();
    expect(calls("import_external_file").map(([, args]) => args)).toEqual([
      expect.objectContaining({ sourcePath: "/Users/u/My Folder", destRel: "src", replace: false }),
      expect.objectContaining({ sourcePath: "/Users/u/a.png", destRel: "src", replace: false }),
    ]);
    expect(useProjectsStore.getState().switchToast).toBeNull();
  });

  it("leaves the drop to the importing view, not the tree inside it", () => {
    render(<Zone />);
    expect(importsDrop(screen.getByTestId("zone"))).toBe(true);
    expect(importsDrop(document.body)).toBe(false);
  });

  it("says so when the drop names no file", async () => {
    await dropOn();
    expect(calls("import_external_file")).toEqual([]);
    expect(useProjectsStore.getState().switchToast).toBe(translateNow("terminal.drop.noPath"));
  });
});
