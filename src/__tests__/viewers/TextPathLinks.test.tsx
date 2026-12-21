/**
 * File paths a document's own text names (`useTextPathLinks`): looked up in the
 * file's folder and its project, `./`/`../` taken from the file's folder, and
 * only paths that exist and open in an in-app viewer become links — in the
 * markdown preview (`linkPathsInHtml`) and as editor link ranges.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emit: vi.fn(() => Promise.resolve()) }));
const openLinkedFile = vi.fn();
vi.mock("../../components/embed/fileViewer/openLinked", () => ({ openLinkedFile: (...args: unknown[]) => openLinkedFile(...args) }));
const openProjectFilesTab = vi.fn();
vi.mock("../../lib/tabs/openProjectFilesTab", () => ({ openProjectFilesTab: (...args: unknown[]) => openProjectFilesTab(...args) }));

import { useOpenFolderLink, useTextPathLinks } from "../../components/embed/fileViewer/textPathLinks";
import { clearPathLinkCache, linkPathsInHtml } from "../../lib/terminal/pathLinks";
import { FileSourceContext, type FileSource } from "../../lib/files/fileAccess";
import { useProjectsStore } from "../../stores/projects";
import { useEditorJumpStore } from "../../stores/viewers/editorJump";
import type { FileEntry } from "../../lib/viewers/fileUtils";
import type { ProjectEntry } from "../../types";

const file = (path: string, isDir = false): FileEntry => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return { name, path, is_dir: isDir, size: 1, extension: !isDir && dot > 0 ? name.slice(dot) : null, mime: null };
};

/** What exists, by the path the backend is asked for. */
const EXISTING: Record<string, FileEntry> = {
  "Scripts/Setup.ps1": file("/p/Scripts/Setup.ps1"),
  "/p/src/a.ts": file("/p/src/a.ts"),
  "Source/Game": file("/p/Source/Game", true),
  "tool.exe": file("/p/docs/tool.exe"),
  "/p/stl/v4_1": file("/p/stl/v4_1", true),
};

const TEXT = "Run `Scripts/Setup.ps1`, see ../src/a.ts:12 and Source/Game, not missing.md or tool.exe.";

function wrapper(source: FileSource) {
  return ({ children }: { children: ReactNode }) => (
    <FileSourceContext.Provider value={source}>{children}</FileSourceContext.Provider>
  );
}

beforeEach(() => {
  clearPathLinkCache();
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string, args: { bases: string[]; candidates: string[] }) => {
    if (cmd !== "resolve_text_paths") return null;
    return args.candidates.map((c) => EXISTING[c] ?? null);
  });
  useProjectsStore.setState({ projects: [{ id: "p", name: "P", directory: "/p", local_file: "/p/project.json" } as unknown as ProjectEntry] });
});

afterEach(() => {
  useProjectsStore.setState({ projects: [] });
});

describe("useTextPathLinks", () => {
  it("links the existing paths that open in the app, from the file's folder then its project", async () => {
    const { result } = renderHook(
      () => useTextPathLinks({ enabled: true, text: TEXT, path: "/p/docs/AGENTS.md", projectId: "p" }),
      { wrapper: wrapper("none") },
    );
    await waitFor(() => expect(result.current.links.size).toBe(3));
    expect([...result.current.links.keys()].sort()).toEqual(["../src/a.ts", "Scripts/Setup.ps1", "Source/Game"]);
    const call = invoke.mock.calls.find(([cmd]) => cmd === "resolve_text_paths");
    expect(call?.[1].bases).toEqual(["/p/docs", "/p"]);
    // `../` is resolved from the file's folder; the backend still confines it.
    expect(call?.[1].candidates).toContain("/p/src/a.ts");

    const ranges = result.current.linkRanges(TEXT);
    expect(ranges.map((r) => TEXT.slice(r.start, r.end))).toEqual(["Scripts/Setup.ps1", "../src/a.ts:12", "Source/Game"]);

    const html = linkPathsInHtml(`<p>${TEXT}</p><pre data-lang="mermaid"><code>Scripts/Setup.ps1</code></pre>`, result.current.links, {
      skip: 'pre[data-lang="mermaid"]',
    });
    const box = document.createElement("div");
    box.innerHTML = html;
    expect([...box.querySelectorAll("a[data-path-link]")].map((a) => a.getAttribute("data-path-link"))).toEqual([
      "Scripts/Setup.ps1",
      "../src/a.ts",
      "Source/Game",
    ]);
    expect(box.querySelector("pre")?.innerHTML).toBe("<code>Scripts/Setup.ps1</code>");
  });

  it("opens a file beside the tab at its line, and follows only a linked caret", async () => {
    const requestJump = vi.spyOn(useEditorJumpStore.getState(), "requestJump");
    const { result } = renderHook(
      () => useTextPathLinks({ enabled: true, text: TEXT, path: "/p/docs/AGENTS.md", projectId: "p", tabKey: "t1" }),
      { wrapper: wrapper("none") },
    );
    await waitFor(() => expect(result.current.links.size).toBe(3));
    const at = TEXT.indexOf("../src");
    expect(result.current.followAt(TEXT, at + 3)).toBe(true);
    expect(openLinkedFile).toHaveBeenCalledWith("t1", "/p/docs", { path: "/p/src/a.ts", viewer: "text", label: "a.ts" });
    expect(requestJump).toHaveBeenCalledWith("/p/src/a.ts", 12, 0);
    openLinkedFile.mockClear();
    expect(result.current.followAt(TEXT, TEXT.indexOf("missing.md") + 2)).toBe(false);
    expect(openLinkedFile).not.toHaveBeenCalled();
    requestJump.mockRestore();
  });

  it("asks nothing for a file read over SFTP or while disabled", async () => {
    renderHook(
      () => useTextPathLinks({ enabled: true, text: TEXT, path: "/p/docs/AGENTS.md", projectId: "p" }),
      { wrapper: wrapper("remote") },
    );
    renderHook(
      () => useTextPathLinks({ enabled: false, text: TEXT, path: "/p/docs/AGENTS.md", projectId: "p" }),
      { wrapper: wrapper("none") },
    );
    await new Promise((r) => setTimeout(r, 500));
    expect(invoke).not.toHaveBeenCalledWith("resolve_text_paths", expect.anything());
  });
});

describe("useOpenFolderLink", () => {
  beforeEach(() => openProjectFilesTab.mockClear());

  it("opens a Markdown link to a folder in a Files tab, and leaves a file to the caller", async () => {
    const { result } = renderHook(() => useOpenFolderLink("/p/README.md", "p"), { wrapper: wrapper("none") });
    await expect(result.current("/p/stl/v4_1")).resolves.toBe(true);
    expect(openProjectFilesTab).toHaveBeenCalledWith(expect.any(Function), "/p", "stl/v4_1", "p");
    openProjectFilesTab.mockClear();
    await expect(result.current("/p/src/a.ts")).resolves.toBe(false);
    await expect(result.current("/p/missing")).resolves.toBe(false);
    expect(openProjectFilesTab).not.toHaveBeenCalled();
  });

  it("asks nothing for a file read over SFTP", async () => {
    const { result } = renderHook(() => useOpenFolderLink("/p/README.md", "p"), { wrapper: wrapper("remote") });
    await expect(result.current("/p/stl/v4_1")).resolves.toBe(false);
    expect(invoke).not.toHaveBeenCalledWith("resolve_text_paths", expect.anything());
  });
});
