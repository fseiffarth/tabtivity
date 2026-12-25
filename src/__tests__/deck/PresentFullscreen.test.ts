import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Window } from "@tauri-apps/api/window";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
let platform = "macos";
vi.mock("../../lib/platform", async (original) => ({
  ...(await original<typeof import("../../lib/platform")>()),
  get PLATFORM() {
    return platform;
  },
}));

import {
  isMacFullscreenChord,
  isPresentFullscreen,
  leaveSimpleFullscreen,
  setPresentFullscreen,
} from "../../components/embed/present/presentFullscreen";

const fakeWindow = (native: boolean) => {
  const setFullscreen = vi.fn(async () => {});
  const win = { label: "present-1a", isFullscreen: async () => native, setFullscreen };
  return { win: win as unknown as Window, setFullscreen };
};

const chord = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init);

beforeEach(() => {
  platform = "macos";
  invoke.mockReset();
});

describe("presentation window fullscreen", () => {
  it("asks the backend on macOS, which knows about simple fullscreen", async () => {
    invoke.mockResolvedValue("fullscreen");
    const { win, setFullscreen } = fakeWindow(false);
    expect(await isPresentFullscreen(win)).toBe(true);
    await setPresentFullscreen(win, false);
    expect(invoke).toHaveBeenLastCalledWith("open_presenter_window", {
      label: "present-1a",
      fullscreen: false,
    });
    expect(setFullscreen).not.toHaveBeenCalled();
  });

  it("uses the window's own calls elsewhere", async () => {
    platform = "linux";
    const { win, setFullscreen } = fakeWindow(false);
    expect(await isPresentFullscreen(win)).toBe(false);
    await setPresentFullscreen(win, true);
    await leaveSimpleFullscreen(win);
    expect(setFullscreen).toHaveBeenCalledWith(true);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("leaves a natively fullscreen window alone before closing it", async () => {
    await leaveSimpleFullscreen(fakeWindow(true).win);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("takes ⌃⌘F on macOS only", () => {
    const keys = { ctrlKey: true, metaKey: true, code: "KeyF" };
    expect(isMacFullscreenChord(chord(keys))).toBe(true);
    expect(isMacFullscreenChord(chord({ ...keys, metaKey: false }))).toBe(false);
    platform = "linux";
    expect(isMacFullscreenChord(chord(keys))).toBe(false);
  });
});
