/**
 * The window plumbing both `?present=` windows share (`components/embed/present`):
 * asking for a seed until answered and saying when nobody does, leaving
 * fullscreen only on an unplug, and closing with its last word awaited.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

const { emit, listeners, win, monitors } = vi.hoisted(() => ({
  emit: vi.fn(async (..._a: unknown[]) => {}),
  listeners: new Map<string, (e: { payload: unknown }) => void>(),
  win: {
    fullscreen: true,
    resized: null as null | (() => void),
    order: [] as string[],
  },
  monitors: { count: 2 },
}));

vi.mock("@tauri-apps/api/event", () => ({
  emit: (...a: unknown[]) => emit(...a),
  listen: async (event: string, cb: (e: { payload: unknown }) => void) => {
    listeners.set(event, cb);
    return () => listeners.delete(event);
  },
}));
vi.mock("@tauri-apps/api/window", () => ({
  availableMonitors: async () => Array.from({ length: monitors.count }, () => ({})),
  getCurrentWindow: () => ({
    isFullscreen: async () => win.fullscreen,
    setFullscreen: async (on: boolean) => {
      win.fullscreen = on;
      win.order.push(`fullscreen:${on}`);
    },
    onResized: async (cb: () => void) => {
      win.resized = cb;
      return () => {};
    },
    onCloseRequested: async () => () => {},
    destroy: async () => {
      win.order.push("destroy");
    },
  }),
}));
vi.mock("../../stores/settings", () => ({
  useSettingsStore: (select: (s: { load: () => Promise<void> }) => unknown) => select({ load: async () => {} }),
}));
vi.mock("../../hooks/useCrossWindowAppearance", () => ({ useCrossWindowAppearance: () => {} }));

import { NO_ANSWER_MS, READY_RETRY_MS, useSeedRequest } from "../../components/embed/present/useSeedRequest";
import { unpluggedToOne, usePresentWindow } from "../../components/embed/present/usePresentWindow";

const flush = () => act(async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
});

beforeEach(() => {
  emit.mockClear();
  listeners.clear();
  win.fullscreen = true;
  win.resized = null;
  win.order = [];
  monitors.count = 2;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("unpluggedToOne", () => {
  it("is an unplug only when the count falls to one", () => {
    expect(unpluggedToOne(2, 1)).toBe(true);
    expect(unpluggedToOne(3, 1)).toBe(true);
    // One all along: F11 on a single monitor stays fullscreen.
    expect(unpluggedToOne(1, 1)).toBe(false);
    expect(unpluggedToOne(3, 2)).toBe(false);
    // Not counted on either side.
    expect(unpluggedToOne(0, 1)).toBe(false);
    expect(unpluggedToOne(2, 0)).toBe(false);
  });
});

describe("useSeedRequest", () => {
  const asks = () => emit.mock.calls.filter(([event]) => event === "ready");

  function mount(heldSeed?: () => string | null) {
    const onSeed = vi.fn();
    const hook = renderHook(() =>
      useSeedRequest<string>({ label: "present-x", seedEvent: "seed-x", readyEvent: "ready", onSeed, heldSeed }),
    );
    return { onSeed, hook };
  }

  it("asks at once and again until a seed lands, then stops", async () => {
    vi.useFakeTimers();
    const { onSeed } = mount();
    await flush();
    expect(asks()).toEqual([["ready", { label: "present-x" }]]);
    await act(async () => {
      vi.advanceTimersByTime(READY_RETRY_MS * 2);
    });
    expect(asks()).toHaveLength(3);

    act(() => listeners.get("seed-x")?.({ payload: "deck" }));
    expect(onSeed).toHaveBeenCalledWith("deck");
    await act(async () => {
      vi.advanceTimersByTime(READY_RETRY_MS * 3);
    });
    expect(asks()).toHaveLength(3);
  });

  it("says nobody answered after its patience, and takes a late answer", async () => {
    vi.useFakeTimers();
    const { onSeed, hook } = mount();
    await flush();
    await act(async () => {
      vi.advanceTimersByTime(NO_ANSWER_MS - 1);
    });
    expect(hook.result.current.unanswered).toBe(false);
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(hook.result.current.unanswered).toBe(true);

    act(() => listeners.get("seed-x")?.({ payload: "late" }));
    expect(onSeed).toHaveBeenCalledWith("late");
    expect(hook.result.current.unanswered).toBe(false);
  });

  it("asks nothing when it already holds a seed", async () => {
    vi.useFakeTimers();
    const { onSeed, hook } = mount(() => "held");
    await flush();
    await act(async () => {
      vi.advanceTimersByTime(NO_ANSWER_MS * 2);
    });
    expect(onSeed).toHaveBeenCalledWith("held");
    expect(asks()).toEqual([]);
    expect(hook.result.current.unanswered).toBe(false);
  });
});

describe("usePresentWindow", () => {
  it("drops out of fullscreen when an unplug leaves one screen", async () => {
    const hook = renderHook(() =>
      usePresentWindow({ initialFullscreen: false, leaveFullscreenOnUnplug: true, beforeClose: async () => {} }),
    );
    await flush();
    expect(hook.result.current).toMatchObject({ fullscreen: true, screens: 2 });

    monitors.count = 1;
    win.resized?.();
    await flush();
    expect(win.order).toEqual(["fullscreen:false"]);
    expect(hook.result.current).toMatchObject({ fullscreen: false, screens: 1 });
  });

  it("stays fullscreen on a monitor that was the only one all along", async () => {
    monitors.count = 1;
    const hook = renderHook(() =>
      usePresentWindow({ initialFullscreen: false, leaveFullscreenOnUnplug: true, beforeClose: async () => {} }),
    );
    await flush();
    win.resized?.();
    await flush();
    expect(win.order).toEqual([]);
    expect(hook.result.current.fullscreen).toBe(true);
  });

  it("keeps fullscreen after an unplug unless asked to leave it", async () => {
    renderHook(() => usePresentWindow({ initialFullscreen: true, beforeClose: async () => {} }));
    await flush();
    monitors.count = 1;
    win.resized?.();
    await flush();
    expect(win.order).toEqual([]);
  });

  it("closes only after its last word has gone out", async () => {
    let release!: () => void;
    const beforeClose = vi.fn(
      () =>
        new Promise<void>((r) => {
          release = () => {
            win.order.push("released");
            r();
          };
        }),
    );
    const hook = renderHook(() => usePresentWindow({ initialFullscreen: true, beforeClose }));
    await flush();
    act(() => hook.result.current.close());
    await flush();
    expect(beforeClose).toHaveBeenCalledTimes(1);
    expect(win.order).toEqual([]);
    release();
    await flush();
    expect(win.order).toEqual(["released", "destroy"]);
  });

  it("still closes when its last word fails", async () => {
    const hook = renderHook(() =>
      usePresentWindow({ initialFullscreen: true, beforeClose: () => Promise.reject(new Error("gone")) }),
    );
    act(() => hook.result.current.close());
    await flush();
    expect(win.order).toEqual(["destroy"]);
  });
});
