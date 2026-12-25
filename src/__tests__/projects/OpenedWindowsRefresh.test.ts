/**
 * A failed read of the opened windows keeps the rows that are known and is
 * nobody's rejection: every caller fires it and moves on.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import { useWindowsStore, type TrackedWindow } from "../../stores/windows";

const win = (id: string, project_id: string | null): TrackedWindow => ({
  id, exec: "viewer", file: null, pid: 1, project_id, role: null, opened_at: 0, window_id: null, origin: "",
});

beforeEach(() => {
  vi.clearAllMocks();
  useWindowsStore.setState({ windows: [win("a", "p1"), win("b", "p2")] });
});

describe("useWindowsStore.refresh", () => {
  it("replaces only the asked project's rows", async () => {
    mockInvoke.mockResolvedValue([win("c", "p1")]);
    await useWindowsStore.getState().refresh("p1");
    expect(useWindowsStore.getState().windows.map((w) => w.id)).toEqual(["b", "c"]);
  });

  it("keeps the last rows and does not reject when the read fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockInvoke.mockRejectedValue("registry unavailable");
    await expect(useWindowsStore.getState().refresh("p1")).resolves.toBeUndefined();
    expect(useWindowsStore.getState().windows.map((w) => w.id)).toEqual(["a", "b"]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
