/**
 * A popout that went away fullscreen comes back fullscreen (native Wayland
 * respawn); the backend says so, and the window's fullscreen mode follows, so
 * its button shows it and the next F11 leaves rather than asks again.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const handlers = new Map<string, () => void>();
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, cb: () => void) => {
    handlers.set(event, cb);
    return () => handlers.delete(event);
  }),
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "detached-p-g-1" }) }));

import { followKeptFullscreen, fullscreenKeptEvent, useFullscreenMode } from "../../lib/window/fullscreenMode";

beforeEach(() => {
  handlers.clear();
  useFullscreenMode.setState({ on: false });
});

describe("followKeptFullscreen", () => {
  it("turns the mode on when the backend kept this popout fullscreen", async () => {
    const off = await followKeptFullscreen("detached-p-g-1");
    expect(useFullscreenMode.getState().on).toBe(false);
    handlers.get(fullscreenKeptEvent("detached-p-g-1"))?.();
    expect(useFullscreenMode.getState().on).toBe(true);
    off();
    expect(handlers.size).toBe(0);
  });

  it("listens under the backend's name for this label only", () => {
    // `subwindow::FULLSCREEN_KEPT_EVENT_PREFIX` + label.
    expect(fullscreenKeptEvent("detached-p-g-1")).toBe("detached-fullscreen-kept-detached-p-g-1");
  });
});
