import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

import { hintPictureOf, PathLinkHint, type PathLinkHover } from "../../components/terminal/PathLinkHint";
import type { FileEntry } from "../../lib/viewers/fileUtils";

const entry = (name: string, size = 10, isDir = false): FileEntry => ({
  name, path: `/p/${name}`, is_dir: isDir, size, extension: name.includes(".") ? name.slice(name.lastIndexOf(".")) : null, mime: null,
});

describe("the picture a path hint shows", () => {
  it("is a raster picture's path and type, read through a local project", () => {
    expect(hintPictureOf(entry("shot.PNG"), "p1")).toEqual({ path: "/p/shot.PNG", projectId: "p1", kind: "image/png" });
    expect(hintPictureOf(entry("plot.jpeg"), null)?.kind).toBe("image/jpeg");
  });

  it("is none for other files, folders and pictures past the ceiling", () => {
    expect(hintPictureOf(entry("a.ts"), "p1")).toBeUndefined();
    expect(hintPictureOf(entry("figure.svg"), "p1")).toBeUndefined();
    expect(hintPictureOf(entry("pics.png", 10, true), "p1")).toBeUndefined();
    expect(hintPictureOf(entry("huge.png", 25 * 1024 * 1024), "p1")).toBeUndefined();
  });
});

describe("the hint's picture", () => {
  const created: string[] = [];
  const revoked: string[] = [];
  beforeEach(() => {
    vi.useFakeTimers();
    invoke.mockReset();
    created.length = 0;
    revoked.length = 0;
    URL.createObjectURL = vi.fn(() => {
      const url = `blob:${created.length}`;
      created.push(url);
      return url;
    });
    URL.revokeObjectURL = vi.fn((url: string) => { revoked.push(url); });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const hover = (picture = hintPictureOf(entry("shot.png"), "p1")): PathLinkHover => ({
    left: 10, top: 400, name: "shot.png", isDir: false, picture,
  });

  it("reads the bytes once the pointer rested, draws them, and lets them go on leave", async () => {
    invoke.mockResolvedValue(new Uint8Array([1, 2, 3]).buffer);
    const view = render(<PathLinkHint hover={hover()} />);
    expect(invoke).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(invoke).toHaveBeenCalledWith("read_file_bytes", { path: "/p/shot.png", projectId: "p1" });
    expect(document.querySelector<HTMLImageElement>(".link-open-hint-picture img")?.src).toBe("blob:0");
    view.rerender(<PathLinkHint hover={null} />);
    expect(revoked).toEqual(["blob:0"]);
    expect(document.querySelector(".link-open-hint")).toBeNull();
  });

  it("reads nothing for a pointer that only crossed the link", async () => {
    const view = render(<PathLinkHint hover={hover()} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    view.rerender(<PathLinkHint hover={null} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("keeps its words alone when the bytes cannot be read", async () => {
    invoke.mockRejectedValue("gone");
    render(<PathLinkHint hover={hover()} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(document.querySelector(".link-open-hint")).not.toBeNull();
    expect(document.querySelector(".link-open-hint-picture")).toBeNull();
  });
});
