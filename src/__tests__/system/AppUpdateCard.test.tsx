/**
 * The window's "a new version is out" card (`AppUpdateCard`, `stores/appRelease`).
 *
 * What is worth locking in:
 *  1. It reads only the stored lookup (`app_release_status`): the card itself
 *     never asks GitHub (`check_app_update`) and never downloads.
 *  2. × keeps that release quiet across a reload, and a newer one shows again.
 *  3. Update… opens Settings → Updates and puts the card away for this run.
 *  4. It steps aside while a print request holds the same corner.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

import { AppUpdateCard } from "../../components/layout/AppUpdateCard";
import { offeredRelease, resetAppRelease, useAppReleaseStore, type AppReleaseStatus } from "../../stores/appRelease";
import { usePrintRequestsStore } from "../../stores/printRequests";
import { BRAND } from "../../lib/brand";

const invokeMock = vi.mocked(invoke);

function status(latest: string, updateAvailable = true): AppReleaseStatus {
  return { current: "0.2.132", latest, updateAvailable, checkedAt: 1_700_000_000 };
}

function backend(answer: AppReleaseStatus | null) {
  invokeMock.mockImplementation((cmd: string) =>
    Promise.resolve(cmd === "app_release_status" ? answer : null),
  );
}

const title = (latest: string) => new RegExp(`${BRAND.display} ${latest.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} is out`);

beforeEach(() => {
  invokeMock.mockReset();
  localStorage.clear();
  resetAppRelease();
  usePrintRequestsStore.setState({ requests: [], later: [], reviewing: null });
});

describe("AppUpdateCard", () => {
  it("shows the stored newer release without asking GitHub itself", async () => {
    backend(status("0.2.140"));
    render(<AppUpdateCard />);
    expect(await screen.findByText(title("0.2.140"))).toBeTruthy();
    expect(screen.getByText(/0\.2\.132/)).toBeTruthy();
    const asked = invokeMock.mock.calls.map(([cmd]) => cmd);
    expect(asked).not.toContain("check_app_update");
    expect(asked).not.toContain("download_app_update");
  });

  it("stays away when the running build is current", async () => {
    backend(status("0.2.132", false));
    render(<AppUpdateCard />);
    await waitFor(() => expect(useAppReleaseStore.getState().status).not.toBeNull());
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("× keeps that release quiet across a reload, and a newer one comes back", async () => {
    backend(status("0.2.140"));
    const view = render(<AppUpdateCard />);
    await userEvent.click(await screen.findByRole("button", { name: "Hide until the next release" }));
    expect(screen.queryByText(title("0.2.140"))).toBeNull();
    view.unmount();

    // A reload: the window forgets everything but localStorage.
    resetAppRelease();
    render(<AppUpdateCard />);
    await waitFor(() => expect(useAppReleaseStore.getState().status?.latest).toBe("0.2.140"));
    expect(screen.queryByText(title("0.2.140"))).toBeNull();

    backend(status("0.2.141"));
    await act(() => useAppReleaseStore.getState().load());
    expect(await screen.findByText(title("0.2.141"))).toBeTruthy();
  });

  it("Update… opens Settings → Updates and hides the card for this run only", async () => {
    backend(status("0.2.140"));
    const opened: unknown[] = [];
    const onOpen = (e: Event) => opened.push((e as CustomEvent).detail);
    window.addEventListener("app:open-settings", onOpen);
    const view = render(<AppUpdateCard />);
    await userEvent.click(await screen.findByRole("button", { name: "Update…" }));
    window.removeEventListener("app:open-settings", onOpen);
    expect(opened).toEqual(["updates"]);
    expect(screen.queryByText(title("0.2.140"))).toBeNull();
    // Not remembered: the next launch reminds again.
    view.unmount();
    resetAppRelease();
    expect(offeredRelease({ ...useAppReleaseStore.getState(), status: status("0.2.140") })).toBe("0.2.140");
  });

  it("steps aside while a print request holds the corner", async () => {
    backend(status("0.2.140"));
    usePrintRequestsStore.setState({
      requests: [{ id: "r1" } as never],
      later: [],
      reviewing: null,
    });
    render(<AppUpdateCard />);
    await waitFor(() => expect(useAppReleaseStore.getState().status).not.toBeNull());
    expect(screen.queryByText(title("0.2.140"))).toBeNull();
    act(() => usePrintRequestsStore.setState({ later: ["r1"] }));
    expect(await screen.findByText(title("0.2.140"))).toBeTruthy();
  });
});
