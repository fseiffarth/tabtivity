/**
 * The Set default app dialog: the list shows "loading" until the scan returns
 * (not "no matching apps"), the search filters it, and icons are asked for a
 * few rows at a time with the row's own `Icon=` value — never every installed
 * app at once, which is what froze the window.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act, fireEvent, waitFor } from "@testing-library/react";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

import { SetDefaultAppDialog } from "../../components/files/SetDefaultAppDialog";

const APPS = Array.from({ length: 120 }, (_, i) => ({
  name: i === 7 ? "LibreOffice Calc" : `App ${String(i).padStart(3, "0")}`,
  exec: i === 7 ? "libreoffice --calc" : `app${i}`,
  icon: i === 7 ? "libreoffice-calc" : `icon${i}`,
}));

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe("SetDefaultAppDialog", () => {
  beforeEach(() => vi.clearAllMocks());

  it("loads, filters, and resolves icons only for a bounded set of rows", async () => {
    const list = deferred<typeof APPS>();
    let iconsInFlight = 0;
    let maxInFlight = 0;
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "list_installed_apps") return list.promise;
      if (cmd === "get_default_apps") return Promise.resolve({ ".xlsx": "libreoffice --calc" });
      if (cmd === "get_project_default_apps") return Promise.resolve({});
      if (cmd === "resolve_app_icon") {
        iconsInFlight += 1;
        maxInFlight = Math.max(maxInFlight, iconsInFlight);
        return new Promise((r) =>
          setTimeout(() => {
            iconsInFlight -= 1;
            r(null);
          }, 1),
        );
      }
      return Promise.resolve(null);
    });

    await act(async () => {
      render(<SetDefaultAppDialog ext=".xlsx" fileName="a.xlsx" projectId="p1" onClose={() => {}} />);
    });
    expect(screen.getByText("Loading installed apps…")).toBeTruthy();
    expect(screen.queryByText("No matching apps.")).toBeNull();

    await act(async () => list.resolve(APPS));
    expect(await screen.findByText("App 000")).toBeTruthy();
    // The saved global mapping opens in the global scope, shown as current.
    expect(screen.getByRole("button", { name: "Global (all projects)" }).getAttribute("aria-pressed")).toBe("true");

    await waitFor(() => {
      const calls = mockInvoke.mock.calls.filter(([c]) => c === "resolve_app_icon");
      expect(calls.length).toBeGreaterThan(0);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    const iconCalls = mockInvoke.mock.calls.filter(([c]) => c === "resolve_app_icon");
    expect(iconCalls.length).toBeLessThan(APPS.length);
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(iconCalls[0][1]).toEqual({ exec: "app0", icon: "icon0" });

    fireEvent.change(screen.getByPlaceholderText("Search installed apps…"), { target: { value: "calc" } });
    await waitFor(() => expect(screen.queryByText("App 000")).toBeNull());
    expect(screen.getByText("LibreOffice Calc")).toBeTruthy();
  });

  it("says no matches only once the list has loaded", async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "list_installed_apps") return Promise.resolve([]);
      return Promise.resolve({});
    });
    await act(async () => {
      render(<SetDefaultAppDialog ext=".xlsx" fileName="a.xlsx" projectId={null} onClose={() => {}} />);
    });
    expect(await screen.findByText("No matching apps.")).toBeTruthy();
  });
});
