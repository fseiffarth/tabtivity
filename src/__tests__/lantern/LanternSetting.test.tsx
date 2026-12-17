/**
 * The interface toggle (`Settings.ui_style`, `lantern_calm`): applied as
 * `data-ui` / `data-calm` on `<html>`, cached for the pre-paint script,
 * broadcast to the other windows, and read in components through
 * `useUiStyle` / `useLanternCalm`. Classic must leave `<html>` exactly as it
 * was before Lantern existed.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({ invoke: vi.fn(), emit: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: ipc.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ emit: ipc.emit, listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ setZoom: () => Promise.resolve() }),
}));

import { applyUiStyle, normalizeUiStyle, UI_STYLE_CHANGED_EVENT, useSettingsStore } from "../../stores/settings";
import { useLanternCalm, useUiStyle } from "../../hooks/useUiStyle";
import { storageDashKey } from "../../lib/brand";
import type { Settings } from "../../types";

const root = () => document.documentElement;

beforeEach(() => {
  localStorage.clear();
  applyUiStyle("classic", null);
});

afterEach(() => {
  useSettingsStore.setState({ settings: null, loaded: false });
  delete root().dataset.softwarePaint;
  delete root().dataset.energySaver;
  vi.clearAllMocks();
});

describe("applyUiStyle", () => {
  it("sets data-ui and, with calm on, data-calm, and caches both for pre-paint", () => {
    applyUiStyle("lantern", true);
    expect(root().getAttribute("data-ui")).toBe("lantern");
    expect(root().getAttribute("data-calm")).toBe("on");
    expect(localStorage.getItem(storageDashKey("ui"))).toBeNull();
    expect(localStorage.getItem(storageDashKey("calm"))).toBe("on");

    applyUiStyle("lantern", false);
    expect(root().hasAttribute("data-calm")).toBe(false);
    expect(localStorage.getItem(storageDashKey("calm"))).toBeNull();
  });

  it("leaves a Classic root without either attribute, and caches only Classic", () => {
    applyUiStyle("lantern", true);
    applyUiStyle("classic", true);
    expect(root().hasAttribute("data-ui")).toBe(false);
    expect(root().hasAttribute("data-calm")).toBe(false);
    expect(localStorage.getItem(storageDashKey("ui"))).toBe("classic");
    expect(localStorage.getItem(storageDashKey("calm"))).toBeNull();
  });

  it("paints Lantern by default: unset or unknown values are Lantern", () => {
    for (const lantern of [null, undefined, "from-a-newer-build"]) {
      applyUiStyle("classic", null);
      applyUiStyle(lantern, null);
      expect(root().getAttribute("data-ui")).toBe("lantern");
      expect(localStorage.getItem(storageDashKey("ui"))).toBeNull();
    }
  });

  it("reads anything but classic as lantern", () => {
    expect(["lantern", "classic", "", undefined, 3].map(normalizeUiStyle)).toEqual(["lantern", "classic", "lantern", "lantern", "lantern"]);
  });
});

describe("a write of the interface", () => {
  it("applies it here and broadcasts it to the other windows", async () => {
    const before = { color_scheme: "dark" } as Settings;
    useSettingsStore.setState({ settings: before, loaded: true });
    ipc.invoke.mockImplementation(async (cmd: string, args: { patch: Partial<Settings> }) =>
      cmd === "patch_settings" ? { ...before, ...args.patch } : undefined,
    );
    await useSettingsStore.getState().updateSettings({ ui_style: "lantern", lantern_calm: true });
    expect(root().getAttribute("data-ui")).toBe("lantern");
    expect(root().getAttribute("data-calm")).toBe("on");
    expect(ipc.emit).toHaveBeenCalledWith(UI_STYLE_CHANGED_EVENT, { style: "lantern", calm: true });
  });

  it("is not re-applied or broadcast by an unrelated write", async () => {
    useSettingsStore.setState({ settings: { ui_style: "lantern" } as Settings, loaded: true });
    ipc.invoke.mockImplementation(async (cmd: string, args: { patch: Partial<Settings> }) =>
      cmd === "patch_settings" ? { ui_style: "lantern", ...args.patch } : undefined,
    );
    await useSettingsStore.getState().updateSettings({ show_untested_tags: true });
    expect(ipc.emit).not.toHaveBeenCalledWith(UI_STYLE_CHANGED_EVENT, expect.anything());
  });
});

describe("useUiStyle / useLanternCalm", () => {
  it("follows the pre-painted root until the settings load, then the setting", () => {
    const { result } = renderHook(() => useUiStyle());
    expect(result.current).toBe("classic");
    act(() => useSettingsStore.setState({ settings: {} as Settings, loaded: true }));
    expect(result.current).toBe("lantern");
    act(() => useSettingsStore.setState({ settings: { ui_style: "classic" } as Settings, loaded: true }));
    expect(result.current).toBe("classic");
  });

  it("is calm on the switch, on the CPU paint path and under Energy Saver", async () => {
    useSettingsStore.setState({ settings: { ui_style: "lantern" } as Settings, loaded: true });
    const { result } = renderHook(() => useLanternCalm());
    expect(result.current).toBe(false);

    act(() => useSettingsStore.setState({ settings: { ui_style: "lantern", lantern_calm: true } as Settings }));
    expect(result.current).toBe(true);
    act(() => useSettingsStore.setState({ settings: { ui_style: "lantern" } as Settings }));
    expect(result.current).toBe(false);

    // The attribute observers report asynchronously (MutationObserver).
    await act(async () => {
      root().dataset.softwarePaint = "on";
      await Promise.resolve();
    });
    expect(result.current).toBe(true);
    await act(async () => {
      delete root().dataset.softwarePaint;
      root().dataset.energySaver = "on";
      await Promise.resolve();
    });
    expect(result.current).toBe(true);
    await act(async () => {
      delete root().dataset.energySaver;
      await Promise.resolve();
    });
    expect(result.current).toBe(false);
  });
});
