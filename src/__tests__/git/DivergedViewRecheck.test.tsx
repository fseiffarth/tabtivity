/**
 * The Diverged view's actions, one row's as well as the bulk ones, act on what
 * their confirmation described: the status is read again after the yes, before
 * each half, and a file whose doomed copy moved meanwhile is left alone and
 * counted: for a take-a-side the copy written over, for a delete either side. A
 * read that fails, does not reach the host or never answers moves nothing and
 * says so.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import { ProjectFilesView } from "../../components/files/ProjectFilesView";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore } from "../../stores/tabs";
import { useRemoteStatusStore } from "../../stores/remote/remoteStatus";
import { useSyncConfirmStore } from "../../stores/remote/syncConfirm";
import { resetSyncStatusPasses, useSyncStore } from "../../stores/remote/sync";
import { clearFileViewSnapshots } from "../../lib/projects/fileViewSnapshots";

const project = {
  id: "p", name: "Project", status: "active", position: 10, local_file: "/p/project.json",
  remote: { host: "gpu.example.org", remote_path: "/home/me/proj" },
};

const row = (rel: string, over: Record<string, unknown> = {}) => ({
  rel_path: rel, is_dir: false, selected: true, state: "amber", auto_sync: false, excluded: false,
  host_mtime: 200, local_mtime: 100, host_diverged: true, local_diverged: false, host_checked: true, ...over,
});

/** Both trees as `sync_status` reads them now. */
let disk: Record<string, ReturnType<typeof row>>;
/** Change one file, as if on disk. */
const touch = (rel: string, over: Record<string, unknown>) => { disk[rel] = { ...disk[rel], ...over }; };
let status: () => Promise<unknown>;
/** Runs when a transfer or delete command arrives, before it answers. */
let during: (cmd: string) => void;

const MOVES = ["sync_pull", "sync_push", "sync_apply_delete"];
const moves = () => mockInvoke.mock.calls.filter(([c]) => MOVES.includes(c)).map(([c, a]) => [c, a.relPaths ?? a.relPath, a.side ?? a.force]);
const alertText = async () => (await screen.findByRole("alert")).textContent;
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const HOST = "Take the remote copy for all";
const LOCAL = "Keep the local copy for all";
const NEWER = "Take the newer copy for all";
const DELETE = "Delete for all files deleted on one side";
const CHANGED = (n: number) => `${n} skipped (changed since this list was read)`;
const UNREACHED = (n: number) => `${n} file(s) did not transfer: the host could not be checked`;

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  clearFileViewSnapshots();
  resetSyncStatusPasses();
  during = () => {};
  status = () => Promise.resolve(Object.values(disk));
  mockInvoke.mockImplementation((cmd: string) => {
    if (cmd === "sync_status") return status();
    if (MOVES.includes(cmd)) during(cmd);
    if (cmd === "sync_push") {
      return Promise.resolve({ pushed: 1, conflicts: [], failed_total: 0, failed: [], first_error: null, skipped_excluded: 0, skipped_tracked: 0 });
    }
    return Promise.resolve([]);
  });
  useProjectsStore.setState({ projects: [project] as never, activeId: "p", loaded: true });
  useTabsStore.setState({ scope: "p", tabsByScope: {} });
  useSyncConfirmStore.setState({ pending: null });
  useRemoteStatusStore.setState({ byProject: { p: { ssh: "connected", vpn: "off" } } });
});

async function mountWith(...rows: ReturnType<typeof row>[]) {
  disk = Object.fromEntries(rows.map((r) => [r.rel_path, r]));
  await useSyncStore.getState().refreshStatus("p");
  await act(async () => {
    render(
      <ProjectFilesView scope="p" projectId="p" project={project as never} projectDir="/p"
        folder="" onFolderChange={() => {}} source="local" setSource={() => {}}
        active mountTree={false} containerClassName="test-view" view="orange" />,
    );
  });
}

/** Click an action, let `meanwhile` happen with its confirmation open, say yes. */
async function confirm(name: string | HTMLElement, meanwhile: () => void = () => {}) {
  await userEvent.click(typeof name === "string" ? button(name) : name);
  await waitFor(() => expect(useSyncConfirmStore.getState().pending).not.toBeNull());
  meanwhile();
  await act(async () => useSyncConfirmStore.getState().proceed());
}
/** The run is over: its buttons are back. */
const settled = () => waitFor(() => expect(document.querySelector("[aria-busy=true]")).toBeNull());

describe("Diverged view, files that moved while the confirmation was open", () => {
  it("takes the host's copy only of the files that still stand", async () => {
    await mountWith(row("a.txt"), row("b.txt"), row("c.txt"));
    await confirm(HOST, () => {
      touch("a.txt", { local_mtime: 150, local_diverged: true });
      // The host's bytes gone meanwhile: nothing left to take.
      touch("b.txt", { host_mtime: null });
    });
    expect(await alertText()).toBe(CHANGED(2));
    expect(moves()).toEqual([["sync_pull", ["c.txt"], undefined]]);
  });

  it.each([
    [HOST, {}, { host_mtime: 250 }, ["sync_pull", ["b.txt", "log.txt"], undefined]],
    [LOCAL, { host_diverged: false, local_diverged: true }, { local_mtime: 150 }, ["sync_push", ["b.txt", "log.txt"], true]],
    [NEWER, {}, { host_mtime: 250 }, ["sync_pull", ["b.txt", "log.txt"], undefined]],
  ])("%s takes a file whose own source is still being written, as it is by then", async (name, listed, change, expected) => {
    await mountWith(row("log.txt", listed), row("b.txt", listed));
    await confirm(name, () => touch("log.txt", change));
    await settled();
    expect(moves()).toEqual([expected]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the force it was confirmed with for the files that still stand", async () => {
    await mountWith(row("a.txt", { host_diverged: false, local_diverged: true }), row("b.txt", { host_diverged: false, local_diverged: true }));
    // The host's bytes changed under the same time: only its side's verdict says so.
    await confirm(LOCAL, () => touch("a.txt", { host_diverged: true }));
    expect(await alertText()).toBe(CHANGED(1));
    expect(moves()).toEqual([["sync_push", ["b.txt"], true]]);
  });

  it("moves nothing when no file still stands", async () => {
    await mountWith(row("a.txt"));
    await confirm(HOST, () => touch("a.txt", { state: "green", host_diverged: false }));
    expect(await alertText()).toBe(CHANGED(1));
    expect(moves()).toEqual([]);
  });

  it("says nothing and moves every file when none changed", async () => {
    await mountWith(row("a.txt"), row("b.txt"));
    await confirm(HOST);
    await settled();
    expect(moves()).toEqual([["sync_pull", ["a.txt", "b.txt"], undefined]]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reads again before the second half of take-newer", async () => {
    await mountWith(row("host.txt"), row("mine-1.txt", { host_diverged: false, local_diverged: true }), row("mine-2.txt", { host_diverged: false, local_diverged: true }));
    during = (cmd) => { if (cmd === "sync_pull") touch("mine-1.txt", { host_mtime: 900, host_diverged: true }); };
    await confirm(NEWER);
    expect(await alertText()).toBe(CHANGED(1));
    expect(moves()).toEqual([["sync_pull", ["host.txt"], undefined], ["sync_push", ["mine-2.txt"], true]]);
  });

  it("deletes no copy that changed or whose twin came back, on either side", async () => {
    const goneHere = { local_mtime: null, local_diverged: true, host_diverged: false };
    const goneThere = { host_mtime: null, host_diverged: true };
    await mountWith(row("here-1.txt", goneHere), row("here-2.txt", goneHere), row("there-1.txt", goneThere), row("there-2.txt", goneThere));
    during = () => touch("there-1.txt", { local_mtime: 777, local_diverged: true });
    await confirm(DELETE, () => touch("here-1.txt", { local_mtime: 100 }));
    expect(await alertText()).toBe(CHANGED(2));
    expect(moves()).toEqual([["sync_apply_delete", "here-2.txt", "host"], ["sync_apply_delete", "there-2.txt", "local"]]);
  });
});

describe("Diverged view, a status read that does not say how the files stand", () => {
  it.each([HOST, LOCAL, NEWER])("moves nothing when the read fails: %s", async (name) => {
    await mountWith(row("a.txt"));
    await confirm(name, () => { status = () => Promise.reject("the session dropped"); });
    expect(await alertText()).toBe("1 file(s) did not transfer: the session dropped");
    expect(moves()).toEqual([]);
    await settled();
    expect(button(HOST).disabled).toBe(false);
  });

  it("counts both sides of a delete it could not check", async () => {
    await mountWith(row("here.txt", { local_mtime: null }), row("there.txt", { host_mtime: null }));
    await confirm(DELETE, () => { status = () => Promise.reject("the session dropped"); });
    expect(await alertText()).toBe("2 file(s) did not transfer: the session dropped");
    expect(moves()).toEqual([]);
  });

  it("moves nothing when the read did not reach the host", async () => {
    await mountWith(row("a.txt"), row("b.txt", { local_diverged: true }));
    // A cold pool: the host's side is unknown, and a host-only change even reads green.
    await confirm(HOST, () => touch("a.txt", { host_mtime: null, host_diverged: false, host_checked: false, state: "green" }));
    expect(await alertText()).toBe(UNREACHED(1));
    expect(moves()).toEqual([]);
  });

  it("overwrites nothing on a host that neither the list nor the read after the yes could look at", async () => {
    const unread = { host_mtime: null, host_diverged: false, local_diverged: true, host_checked: false };
    await mountWith(row("a.txt", unread), row("b.txt", { local_diverged: true, host_diverged: false }));
    await confirm(LOCAL);
    expect(await alertText()).toBe(UNREACHED(1));
    expect(moves()).toEqual([["sync_push", ["b.txt"], true]]);
  });

  it("shows that it is checking while a slow read is out, and starts nothing before it answers", async () => {
    await mountWith(row("a.txt"));
    let answer!: () => void;
    await confirm(HOST, () => {
      status = () => new Promise((resolve) => { answer = () => { status = () => Promise.resolve(Object.values(disk)); resolve(Object.values(disk)); }; });
    });
    expect((await screen.findByRole("status")).textContent).toContain("Checking what this would transfer");
    for (const name of [HOST, LOCAL, NEWER]) expect(button(name).disabled).toBe(true);
    expect(moves()).toEqual([]);
    await act(async () => answer());
    await settled();
    expect(moves()).toEqual([["sync_pull", ["a.txt"], undefined]]);
    expect(screen.queryByRole("status")).toBeNull();
    expect(button(HOST).disabled).toBe(false);
  });

  it("gives up on a read that never answers, and does not act on it later", async () => {
    await mountWith(row("a.txt"));
    let answer!: () => void;
    await userEvent.click(button(HOST));
    await waitFor(() => expect(useSyncConfirmStore.getState().pending).not.toBeNull());
    status = () => new Promise((resolve) => { answer = () => resolve(Object.values(disk)); });
    vi.useFakeTimers();
    try {
      await act(async () => useSyncConfirmStore.getState().proceed());
      await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    } finally {
      vi.useRealTimers();
    }
    expect(await alertText()).toBe(UNREACHED(1));
    expect(button(HOST).disabled).toBe(false);
    await act(async () => answer());
    expect(moves()).toEqual([]);
  });
});

describe("Diverged view, one row's action", () => {
  const TAKE = "Take the remote copy";
  const KEEP = "Keep the local copy";
  const DEL_HOST = "Delete the remote copy too";
  const DEL_LOCAL = "Delete the local copy too";
  const rowButton = (rel: string, name: string) =>
    within(screen.getByText(rel).closest(".sp-row") as HTMLElement).getByRole("button", { name }) as HTMLButtonElement;
  const goneHere = { local_mtime: null, local_diverged: true, host_diverged: false };
  const goneThere = { host_mtime: null, host_diverged: true };

  it.each([
    [TAKE, {}, { local_mtime: 150, local_diverged: true }],
    [KEEP, {}, { host_mtime: 250 }],
    // The last copy anywhere, edited while its question was open.
    [DEL_HOST, goneHere, { host_mtime: 250, host_diverged: true }],
    [DEL_LOCAL, goneThere, { local_mtime: 150, local_diverged: true }],
  ])("%s leaves a file alone that changed while the question was open", async (name, listed, change) => {
    await mountWith(row("a.txt", listed), row("b.txt"));
    await confirm(rowButton("a.txt", name), () => touch("a.txt", change));
    expect(await alertText()).toBe(CHANGED(1));
    expect(moves()).toEqual([]);
  });

  it.each([
    [TAKE, { host_mtime: 250 }, ["sync_pull", ["a.txt"], undefined]],
    [KEEP, { local_mtime: 150, local_diverged: true }, ["sync_push", ["a.txt"], true]],
  ])("%s goes through when only the copy it takes changed", async (name, change, expected) => {
    await mountWith(row("a.txt"), row("b.txt"));
    await confirm(rowButton("a.txt", name), () => touch("a.txt", change));
    await settled();
    expect(moves()).toEqual([expected]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    [TAKE, {}, ["sync_pull", ["a.txt"], undefined]],
    [KEEP, {}, ["sync_push", ["a.txt"], true]],
    [DEL_HOST, goneHere, ["sync_apply_delete", "a.txt", "host"]],
    [DEL_LOCAL, goneThere, ["sync_apply_delete", "a.txt", "local"]],
  ])("%s goes through on an unchanged file, and on no other", async (name, listed, expected) => {
    await mountWith(row("a.txt", listed), row("b.txt", listed));
    await confirm(rowButton("a.txt", name), () => touch("b.txt", { local_mtime: 5 }));
    await waitFor(() => expect(moves()).toEqual([expected]));
    await settled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([[TAKE, {}], [KEEP, {}], [DEL_HOST, goneHere], [DEL_LOCAL, goneThere]])("%s does nothing when the status cannot be read", async (name, listed) => {
    await mountWith(row("a.txt", listed));
    await confirm(rowButton("a.txt", name), () => { status = () => Promise.reject("the session dropped"); });
    expect(await alertText()).toBe("1 file(s) did not transfer: the session dropped");
    expect(moves()).toEqual([]);
  });

  it("holds its own row and the bulk actions until it is through, and leaves the other rows usable", async () => {
    await mountWith(row("a.txt"), row("b.txt"));
    const answers: (() => void)[] = [];
    mockInvoke.mockImplementation((cmd: string, args: { relPaths?: string[] }) => {
      if (cmd === "sync_status") return status();
      if (cmd === "sync_pull") return new Promise((resolve) => answers.push(() => resolve({ pulled: args.relPaths!.length })));
      return Promise.resolve([]);
    });
    await confirm(rowButton("a.txt", TAKE));
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(rowButton("a.txt", TAKE).disabled).toBe(true);
    expect(rowButton("a.txt", KEEP).disabled).toBe(true);
    expect(button(HOST).disabled).toBe(true);
    await confirm(rowButton("b.txt", TAKE));
    await waitFor(() => expect(answers).toHaveLength(2));
    // The first to end does not free what the other still holds.
    await act(async () => answers[0]());
    await waitFor(() => expect(rowButton("a.txt", TAKE).disabled).toBe(false));
    expect(rowButton("b.txt", TAKE).disabled).toBe(true);
    expect(button(HOST).disabled).toBe(true);
    await act(async () => answers[1]());
    await settled();
    expect(button(HOST).disabled).toBe(false);
  });
});
