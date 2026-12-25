/**
 * The intro's "Your tools" page: three switches on the live settings, saved one
 * key at a time, and the signal by which `AppShell` drops the separate
 * remote-features ask that waits behind a fresh install's wizard.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn(async () => {}) }));

import { HowToStart } from "../../components/layout/HowToStart";
import { ToolsPage } from "../../components/layout/intro/ToolsPage";
import { writeIntroPage } from "../../components/layout/intro/introData";
import { useSettingsStore } from "../../stores/settings";
import type { Settings } from "../../types";

let disk: Record<string, unknown> = {};
let patches: unknown[] = [];

function start(settings: Partial<Settings>) {
  disk = { ...settings };
  useSettingsStore.setState({ settings: { ...settings } as Settings, loaded: true });
}

const box = (name: RegExp) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
const VPN = /OpenVPN tunnel control/;
const MACHINES = /Global remote machines/;
const HINTS = /Show contextual hints/;

beforeEach(() => {
  localStorage.clear();
  patches = [];
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string, args?: { patch?: Record<string, unknown> }) => {
    if (cmd !== "patch_settings") throw new Error(`unmocked ${cmd}`);
    patches.push(args?.patch);
    disk = { ...disk, ...args?.patch };
    return disk;
  });
  start({});
});
afterEach(cleanup);

describe("Your tools page", () => {
  it("shows the live settings, on where nothing is set", () => {
    start({ machines_enabled: false });
    render(<ToolsPage />);
    expect(box(VPN).checked).toBe(true);
    expect(box(MACHINES).checked).toBe(false);
    expect(box(HINTS).checked).toBe(true);
    expect(patches).toEqual([]);
  });

  it("saves only the switch that was toggled", async () => {
    render(<ToolsPage />);
    fireEvent.click(box(VPN));
    await waitFor(() => expect(patches).toEqual([{ vpn_enabled: false }]));
    fireEvent.click(box(HINTS));
    await waitFor(() => expect(patches).toEqual([{ vpn_enabled: false }, { hints_enabled: false }]));
    await waitFor(() => expect(box(HINTS).checked).toBe(false));
    expect(box(VPN).checked).toBe(false);
    expect(box(MACHINES).checked).toBe(true);
  });

  it("says when a write failed and puts the switch back", async () => {
    invoke.mockRejectedValue("settings are locked");
    render(<ToolsPage />);
    fireEvent.click(box(MACHINES));
    expect((await screen.findByRole("alert")).textContent).toContain("settings are locked");
    expect(box(MACHINES).checked).toBe(true);
  });

  it("reports being seen once, whatever the caller re-renders with", () => {
    const seen = vi.fn();
    const { rerender } = render(<ToolsPage onSeen={() => seen()} />);
    rerender(<ToolsPage onSeen={() => seen()} />);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("the wizard reports it only when the page is reached", async () => {
    const seen = vi.fn();
    writeIntroPage("goals");
    await act(async () => {
      render(<HowToStart onClose={vi.fn()} onToolsSeen={seen} />);
    });
    expect(seen).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Next/ }));
    });
    expect(box(VPN)).toBeTruthy();
    expect(seen).toHaveBeenCalledTimes(1);
  });
});
