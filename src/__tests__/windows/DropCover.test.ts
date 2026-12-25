import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { settleSeen } from "../../lib/window/dropCover";

const drop = { cancelled: false, inMain: true, overPopoutId: "g2" as string | null, phys: {} };
const from = { detachedScope: "p", detachedGroupId: "g1" };
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("settleSeen", () => {
  beforeEach(() => {
    invoke.mockReset(); // a returned function would run as teardown
  });

  it("takes out the windows the backend calls covered", async () => {
    invoke.mockImplementation((_c, a: { registryId: string }) =>
      Promise.resolve(a.registryId === "main" ? "covered" : "open"),
    );
    const settle = vi.fn();
    settleSeen("main", "pop", from, () => 1, settle, drop);
    await flush();
    expect(settle).toHaveBeenCalledWith({ ...drop, inMain: false });
  });

  it("names the dragged popout with every question", async () => {
    invoke.mockResolvedValue("open");
    settleSeen("main", "pop", from, () => 1, vi.fn(), drop);
    await flush();
    for (const registryId of ["main", "pop"]) {
      expect(invoke).toHaveBeenCalledWith("detached_window_frontmost", {
        registryId,
        coverSource: "detached-p-g1",
      });
    }
  });

  it.each([
    ["an older backend's bool", () => Promise.resolve(false)],
    ["a failing call", () => Promise.reject(new Error("no"))],
  ])("keeps the geometric answer on %s", async (_n, answer) => {
    invoke.mockImplementation(answer);
    const settle = vi.fn();
    settleSeen("main", "pop", from, () => 1, settle, drop);
    await flush();
    expect(settle).toHaveBeenCalledWith(drop);
  });

  it("settles a drop without coordinates at once, unasked", () => {
    const settle = vi.fn();
    settleSeen("main", undefined, from, () => 1, settle, { ...drop, phys: null });
    expect(settle).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("drops the answer of a gesture that was replaced meanwhile", async () => {
    invoke.mockResolvedValue("open");
    let gesture = 1;
    const settle = vi.fn();
    settleSeen("main", undefined, from, () => gesture, settle, drop);
    gesture = 2;
    await flush();
    expect(settle).not.toHaveBeenCalled();
  });
});
