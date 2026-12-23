/**
 * The transfer confirmation's take-newer ask names both directions in one
 * dialog, and any open ask is withdrawn when the user switches project.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));

import { SyncConfirmDialog } from "../../components/common/SyncConfirmDialog";
import { useProjectsStore } from "../../stores/projects";
import { confirmSyncTransfer, useSyncConfirmStore, type SyncTransferRequest } from "../../stores/remote/syncConfirm";

const PREVIEW = {
  files: 1,
  bytes: 10,
  overwrites: 1,
  destructive: [],
  destructiveTotal: 0,
  conflicts: 0,
  tracked: 0,
  exact: true,
};

beforeEach(() => {
  mockInvoke.mockReset();
  mockInvoke.mockResolvedValue(PREVIEW);
  useSyncConfirmStore.setState({ pending: null });
  useProjectsStore.setState({ activeId: "p1" });
});

describe("SyncConfirmDialog", () => {
  it("asks once for take-newer, naming each direction's files", async () => {
    render(<SyncConfirmDialog />);
    let answer: Promise<boolean> = Promise.resolve(false);
    act(() => {
      answer = confirmSyncTransfer({
        projectId: "p1",
        relPath: "",
        isDir: true,
        label: "proj",
        newer: { host: ["h.txt"], local: ["l.txt"] },
        force: true,
      });
    });
    expect(await screen.findByText("Take the newer copies?")).toBeTruthy();
    expect(screen.getByText(/newer on the host/)).toBeTruthy();
    expect(screen.getByText(/newer locally/)).toBeTruthy();
    expect(screen.getByText("h.txt")).toBeTruthy();
    expect(screen.getByText("l.txt")).toBeTruthy();
    act(() => screen.getByRole("button", { name: "Take newer" }).click());
    expect(await answer).toBe(true);
  });

  it("asks once for a delete on both sides, naming each side's files and pricing nothing", async () => {
    render(<SyncConfirmDialog />);
    let answer: Promise<boolean> = Promise.resolve(false);
    act(() => {
      answer = confirmSyncTransfer({
        projectId: "p1",
        relPath: "",
        isDir: true,
        label: "proj",
        deletes: { host: Array.from({ length: 22 }, (_, i) => `h${i}.txt`), local: ["l.txt"] },
      });
    });
    expect(await screen.findByRole("heading", { name: /Delete the remaining copies too\?/ })).toBeTruthy();
    expect(screen.getByText(/^22 file\(s\) were deleted from the local mirror\. This deletes the remote host's copies/)).toBeTruthy();
    expect(screen.getByText(/^1 file\(s\) were deleted on the remote host\. This deletes the local mirror's copies/)).toBeTruthy();
    expect(screen.getByText("h0.txt")).toBeTruthy();
    expect(screen.getByText("…and 2 more.")).toBeTruthy();
    expect(screen.getByText("l.txt")).toBeTruthy();
    expect(screen.getByText(/last remaining copy/)).toBeTruthy();
    expect(screen.queryByText(/Checking what this would transfer/)).toBeNull();
    expect(mockInvoke).not.toHaveBeenCalled();
    act(() => screen.getByRole("button", { name: "Delete" }).click());
    expect(await answer).toBe(true);
  });

  it("offers Git sync, not a lone Cancel, when only git-tracked files are in scope", async () => {
    mockInvoke.mockImplementation(async (cmd: string) =>
      cmd === "sync_transfer_preview"
        ? { ...PREVIEW, files: 0, bytes: 0, overwrites: 0, tracked: 1 }
        : {},
    );
    render(<SyncConfirmDialog />);
    let answer: Promise<boolean> = Promise.resolve(true);
    act(() => {
      answer = confirmSyncTransfer({
        projectId: "p1",
        direction: "push",
        relPath: "DATASETS.md",
        isDir: false,
        label: "DATASETS.md",
      });
    });
    expect(await screen.findByText(/reach the other side through Git sync/)).toBeTruthy();
    // No "will be copied to the host" headline over a transfer that moves nothing.
    expect(screen.queryByText(/will be copied to the host/)).toBeNull();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Copy to host|Overwrite host/ })).toBeNull();
    act(() => screen.getByRole("button", { name: /Sync Git now/ }).click());
    // Nothing moved as bytes, so the transfer's caller still reads "no".
    expect(await answer).toBe(false);
    expect(mockInvoke).toHaveBeenCalledWith("git_peer_sync_now", { projectId: "p1" });
  });

  it("stays open and names the reason when Git sync comes back out of step", async () => {
    mockInvoke.mockImplementation(async (cmd: string) =>
      cmd === "sync_transfer_preview"
        ? { ...PREVIEW, files: 0, bytes: 0, overwrites: 0, tracked: 2 }
        : { status: "desynchronized", detail: "fast-forward refused." },
    );
    render(<SyncConfirmDialog />);
    act(() => {
      void confirmSyncTransfer({
        projectId: "p1",
        direction: "push",
        relPath: "rgt",
        isDir: true,
        label: "rgt",
      });
    });
    act(() => {
      void screen.findByRole("button", { name: /Sync Git now/ }).then((b) => b.click());
    });
    expect(await screen.findByText(/not in step: fast-forward refused\./)).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  describe("an upload's counts", () => {
    const pushAsk = async (preview: Partial<typeof PREVIEW>, ask: Partial<SyncTransferRequest> = {}) => {
      mockInvoke.mockResolvedValue({ ...PREVIEW, ...preview });
      render(<SyncConfirmDialog />);
      act(() => {
        void confirmSyncTransfer({ projectId: "p1", direction: "push", relPath: "src", isDir: true, label: "src", ...ask });
      });
      await screen.findByText(/^\d+ file\(s\), /);
      return screen.getByRole("dialog").textContent ?? "";
    };

    it("counts every overwritten file of a forced upload, and names the lost ones", async () => {
      const text = await pushAsk({ files: 2, overwrites: 2, destructive: ["a.txt"] as never, destructiveTotal: 1 }, { force: true });
      expect(text).toContain("2 of them already exist on the host and will be replaced.");
      expect(text).toContain("1 host file(s) changed since the last sync.");
      expect(text).toContain("This overwrites the other side even where it has changed.");
      expect(text).not.toContain("left alone");
      expect(screen.getByRole("button", { name: "Overwrite host" }).className).toBe("danger");
    });

    it("does not say a file will be copied when it is the one left alone", async () => {
      const text = await pushAsk({ files: 1, overwrites: 1, conflicts: 1 }, { relPath: "new.txt", isDir: false, label: "new.txt", newFiles: true });
      expect(text).toContain("1 file(s) changed on the host will be left alone.");
      expect(text).not.toMatch(/will be (copied|written|replaced)/);
    });

    it("keeps the overwrite warning when a blocked file may be one deleted on the host", async () => {
      // One host copy moved out of its base by being deleted: blocked, and not
      // among the overwrites, so the other file's copy is the one replaced.
      const text = await pushAsk({ files: 2, overwrites: 1, conflicts: 1 }, { asksPerFile: true });
      expect(text).toContain("will be written over the host's copies.");
      expect(text).not.toContain("Nothing on the host is replaced");
      expect(screen.getByRole("button", { name: "Overwrite host" })).toBeTruthy();
    });

    it("never states fewer replaced files than there may be", async () => {
      // Two unchanged host copies are replaced; the blocked one was deleted there.
      const text = await pushAsk({ files: 3, overwrites: 2, conflicts: 1 });
      expect(text).toContain("Up to 2 of them already exist on the host and will be replaced.");
      expect(text).toContain("1 file(s) changed on the host will be left alone.");
    });

    it("counts exactly where a blocked file can only be one the host holds", async () => {
      const text = await pushAsk({ files: 3, overwrites: 2, conflicts: 1 }, { newFiles: true });
      expect(text).toContain("1 of them already exist on the host and will be replaced.");
      expect(text).not.toContain("Up to");
    });

    it("does not call a file left alone that the check could not look at", async () => {
      // The backend counts a synced file whose host stat failed as a conflict; the
      // push looks again, and writes over the host's copy if it answers this time.
      const text = await pushAsk({ files: 1, overwrites: 0, conflicts: 1, exact: false }, { relPath: "a.txt", isDir: false, label: "a.txt" });
      expect(text).toContain("Your local copy of a.txt will be written over the host's copy.");
      expect(text).toContain("what would be replaced is unknown");
      expect(text).not.toContain("left alone");
      expect(screen.getByRole("button", { name: "Overwrite host" })).toBeTruthy();
    });
  });

  it.each([
    ["names a file too large to compare apart from the ones that differ", { notCompared: ["big.bin"], notComparedTotal: 2 }, [
      "1 local file(s) hold changes that are nowhere else. This will lose them:notes.txt",
      "2 local file(s) could not be compared with the host's copy (too large). They may be identical to it, or hold changes that are nowhere else:big.bin…and 1 more.",
    ]],
    ["names every file as changed when none was too large", { destructiveTotal: 2 }, [
      "2 local file(s) hold changes that are nowhere else. This will lose them:big.binnotes.txt",
    ]],
  ])("a pull %s", async (_, facts, boxes) => {
    mockInvoke.mockResolvedValue({ ...PREVIEW, files: 3, overwrites: 3, destructive: ["big.bin", "notes.txt"], destructiveTotal: 3, ...facts });
    render(<SyncConfirmDialog />);
    act(() => {
      void confirmSyncTransfer({ projectId: "p1", direction: "pull", relPath: "", isDir: true, label: "proj" });
    });
    await screen.findByText(/^\d+ file\(s\), /);
    expect(Array.from(document.querySelectorAll(".sync-confirm-loss"), (box) => box.textContent)).toEqual(boxes);
  });

  it("withdraws an open ask when the project switches", async () => {
    render(<SyncConfirmDialog />);
    let answer: Promise<boolean> = Promise.resolve(true);
    act(() => {
      answer = confirmSyncTransfer({
        projectId: "p1",
        direction: "pull",
        relPath: "",
        isDir: true,
        label: "proj",
      });
    });
    expect(await screen.findByRole("dialog")).toBeTruthy();
    act(() => useProjectsStore.setState({ activeId: "p2" }));
    expect(await answer).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
