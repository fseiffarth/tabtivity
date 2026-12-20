/**
 * The archive's list, in the side panel's Archive view and in the + menu's
 * Archived tabs dialog: a toolbar with the filter and the bulk delete, then
 * one two-line row per tab saying what kind of tab it was.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve([])) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emit: vi.fn(() => Promise.resolve()) }));

import { TabArchiveDialog, TabArchiveList, archiveGroupOf } from "../../components/tabs/TabArchiveList";
import { useTabArchiveStore, type ArchivedTab } from "../../stores/tabArchive";

const NOW = Date.now();
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
// Archived this hour (Today), three days ago (This week), forty days ago (Older).
const ENTRIES: ArchivedTab[] = [
  { id: "a", archivedAt: NOW - 1_000, tab: { key: "k1", label: "Thumb cluster keymap", cmd: "claude", cwd: "/p", kind: "agent" } },
  { id: "b", archivedAt: NOW - 3 * DAY, tab: { key: "k2", label: "zmk_build.sh", cmd: "bash", cwd: "/p", kind: "shell" } },
  { id: "c", archivedAt: NOW - 40 * DAY, tab: { key: "k3", label: "guide.pdf", cmd: "", cwd: "/p", kind: "embed", viewer: "pdf", embedPath: "/p/guide.pdf" } },
];

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (command) => (command === "tab_archive_list" ? ENTRIES : command === "tab_archive_take" ? null : []));
  useTabArchiveStore.setState({ byScope: {} });
});

describe("archiveGroupOf", () => {
  it("sorts a time into Today, This week or Older by the local day and the last seven days", () => {
    const now = new Date(2026, 11, 20, 15, 0).getTime();
    expect(archiveGroupOf(new Date(2026, 11, 20, 0, 5).getTime(), now)).toBe("today");
    expect(archiveGroupOf(new Date(2026, 11, 19, 23, 59).getTime(), now)).toBe("week");
    expect(archiveGroupOf(new Date(2026, 11, 13, 16, 0).getTime(), now)).toBe("week");
    expect(archiveGroupOf(new Date(2026, 11, 13, 14, 0).getTime(), now)).toBe("older");
    expect(archiveGroupOf(0, now)).toBe("older");
  });
});

describe("TabArchiveList", () => {
  it("groups the rows Today / This week / Older, Older folded, and counts them in the title", async () => {
    await act(async () => { render(<TabArchiveList scope="p" />); });
    const title = screen.getByRole("heading", { name: /Archive/ });
    expect(title.closest(".sp-toolbar")).not.toBeNull();
    expect(title.querySelector(".sp-count")?.textContent).toBe("3");
    const heads = Array.from(document.querySelectorAll(".tab-archive-group-head"));
    expect(heads.map((h) => h.textContent)).toEqual(["Today1", "This week1", "Older1"]);
    expect(heads.map((h) => h.getAttribute("aria-expanded"))).toEqual(["true", "true", "false"]);
    // The folded group's row is not drawn until its head is opened.
    expect(screen.getAllByTestId("tab-archive-row")).toHaveLength(2);
    fireEvent.click(heads[2]);
    expect(screen.getAllByTestId("tab-archive-row")).toHaveLength(3);
  });

  it("leaves Older open when it is the only group", async () => {
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "tab_archive_list" ? ENTRIES.filter((e) => e.id === "c") : [],
    );
    await act(async () => { render(<TabArchiveList scope="p" />); });
    expect(screen.getAllByTestId("tab-archive-row")).toHaveLength(1);
  });

  it("shows each row's label over its kind word and time, the agent's CLI for an agent", async () => {
    await act(async () => { render(<TabArchiveList scope="p" />); });
    fireEvent.click(document.querySelector('[data-group="older"] .tab-archive-group-head') as HTMLElement);
    const rows = screen.getAllByTestId("tab-archive-row");
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => within(row).getByTestId("tab-archive-kind").textContent)).toEqual(["Claude", "Shell", "PDF viewer"]);
    expect(within(rows[0]).getByText("Thumb cluster keymap")).toBeTruthy();
    expect(within(rows[0]).getByTestId("tab-archive-time").textContent).toBeTruthy();
    // Restore and Delete are icon buttons with their own names; the bulk delete sits in the title row.
    expect(within(rows[1]).getByRole("button", { name: "Open zmk_build.sh again" })).toBeTruthy();
    expect(within(rows[1]).getByRole("button", { name: "Delete zmk_build.sh from the archive" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete 3" }).closest(".sp-toolbar")).not.toBeNull();
  });

  it("opens the filter from the search icon, and the bulk delete follows the filter", async () => {
    await act(async () => { render(<TabArchiveList scope="p" />); });
    expect(screen.queryByRole("searchbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Filter archived tabs" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter archived tabs" }), { target: { value: "zmk" } });
    expect(screen.getAllByTestId("tab-archive-row")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /^Delete \d/ })).toBeNull();
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter archived tabs" }), { target: { value: "nothing" } });
    expect(screen.getByText("No archived tab matches the filter.")).toBeTruthy();
  });

  it("restores from the dialog, which has no title row of its own, and closes it", async () => {
    const onClose = vi.fn();
    await act(async () => { render(<TabArchiveDialog scope="p" onClose={onClose} />); });
    expect(document.querySelector(".sp-view-title")).toBeNull();
    // The dialog keeps its filter field in view.
    expect(screen.getByRole("searchbox", { name: "Filter archived tabs" })).toBeTruthy();
    fireEvent.click(document.querySelector('[data-group="older"] .tab-archive-group-head') as HTMLElement);
    expect(screen.getAllByTestId("tab-archive-row")).toHaveLength(3);
    await act(async () => { fireEvent.click(screen.getByTitle("Open guide.pdf again")); });
    expect(vi.mocked(invoke).mock.calls.some(([name]) => name === "tab_archive_take")).toBe(true);
    expect(onClose).toHaveBeenCalled();
  });
});
