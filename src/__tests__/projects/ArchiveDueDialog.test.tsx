/**
 * The popup about projects archived past the keep period: nothing is deleted
 * before the user confirms it, unticked projects are kept, and "Not now"
 * changes nothing.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));

import { ArchiveDueDialog } from "../../components/projects/ArchiveDueDialog";
import { QUEUED_CONFIRM_DELAY_MS } from "../../lib/queuedConfirm";

const row = (id: string, due: boolean, remote = false) => ({
  id,
  name: `Project ${id}`,
  archived_at: "2026-10-01T08:00:00.000Z",
  remote,
  due,
});
let archive: ReturnType<typeof row>[] = [];
let failDelete = false;

const writes = () =>
  mockInvoke.mock.calls
    .filter(([cmd]) => cmd === "delete_due_archived_project" || cmd === "keep_archived_project")
    .map(([cmd, args]) => `${cmd}:${(args as { projectId: string }).projectId}`);

async function show() {
  render(<ArchiveDueDialog />);
  // The list answers first; the arming delay starts once the dialog is up.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(QUEUED_CONFIRM_DELAY_MS + 1);
  });
}

async function click(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
    await vi.advanceTimersByTimeAsync(1);
  });
}

describe("ArchiveDueDialog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    failDelete = false;
    mockInvoke.mockReset();
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "list_archived_projects") return archive;
      if (cmd === "archived_mirror_unsynced") return { total: 2, branches: [{ name: "main", count: 2 }], verified: true };
      if (cmd === "delete_due_archived_project" && failDelete) throw "locked";
      return true;
    });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("stays closed while nothing is due", async () => {
    archive = [row("a", false)];
    await show();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(writes()).toEqual([]);
  });

  it("deletes nothing on its own and waits before Delete can be pressed", async () => {
    archive = [row("a", true), row("b", false)];
    render(<ArchiveDueDialog />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.getByText("Project a")).toBeTruthy();
    expect(screen.queryByText("Project b")).toBeNull();
    expect(screen.getByRole("button", { name: "Delete 1 project" })).toHaveProperty("disabled", true);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Not now" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    });
    expect(writes()).toEqual([]);
  });

  it("deletes the ticked projects and keeps the unticked ones", async () => {
    archive = [row("a", true), row("b", true)];
    await show();
    fireEvent.click(screen.getByRole("checkbox", { name: /Project b/ }));
    await click("Delete 1 project");
    expect(writes()).toEqual(["delete_due_archived_project:a", "keep_archived_project:b"]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps every listed project on Ask again in 30 days, ticked or not", async () => {
    archive = [row("a", true), row("b", true)];
    await show();
    fireEvent.click(screen.getByRole("checkbox", { name: /Project b/ }));
    await click("Ask again in 30 days");
    expect(writes()).toEqual(["keep_archived_project:a", "keep_archived_project:b"]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("cannot delete with nothing ticked", async () => {
    archive = [row("a", true)];
    await show();
    fireEvent.click(screen.getByRole("checkbox", { name: /Project a/ }));
    expect(screen.getByRole("button", { name: "Delete 0 projects" })).toHaveProperty("disabled", true);
  });

  it("changes nothing on Not now, and asks again after a day", async () => {
    archive = [row("a", true)];
    await show();
    await click("Not now");
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12 * 60 * 60 * 1000);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(18 * 60 * 60 * 1000);
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(writes()).toEqual([]);
  });

  it("warns about commits only the archived copy has", async () => {
    archive = [row("a", true, true)];
    await show();
    expect(screen.getByText(/2 local commits on main were never synced/)).toBeTruthy();
  });

  it("stays open with the reason when a delete fails", async () => {
    archive = [row("a", true)];
    failDelete = true;
    await show();
    await click("Delete 1 project");
    expect(screen.getByText(/locked/)).toBeTruthy();
    expect(screen.getByText("Project a")).toBeTruthy();
  });
});
