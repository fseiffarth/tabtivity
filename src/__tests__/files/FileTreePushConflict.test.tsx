/**
 * The file tree's push asks per file the host changed: keep local, take host or
 * skip. The answer is about the file as it stood when asked, so both copies are
 * looked at again first; one that changed meanwhile is left alone and reported,
 * and a look that fails touches nothing.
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

/** A row both sides know, its host copy changed since the last sync. */
const row = (rel: string, over: Record<string, unknown> = {}) => ({
  rel_path: rel, is_dir: false, selected: true, state: "amber", auto_sync: false, excluded: false,
  host_mtime: 200, local_mtime: 100, host_diverged: true, local_diverged: false, host_checked: true, ...over,
});
/** A file never synced that both sides hold: its row says nothing of the host. */
const fresh = (rel: string) => row(rel, { state: "localnew", selected: false, host_mtime: null, host_diverged: false, local_diverged: true, host_checked: false });
const side = (size: number, mtime: number) => ({ exists: true, size, mtime });

let rows: Record<string, ReturnType<typeof row>>;
/** What `sync_file_meta` finds of one file now. */
let meta: Record<string, { local: ReturnType<typeof side>; host: ReturnType<typeof side> }>;
let status: () => Promise<unknown>;
let fileMeta: (rel: string) => Promise<unknown>;
/** What the preview of a forced push finds on the host. */
let gone: () => Promise<unknown>;
let forced: unknown;
const touch = (rel: string, over: Record<string, unknown>) => { rows[rel] = { ...rows[rel], ...over }; };

const result = (over: Record<string, unknown> = {}) =>
  ({ pushed: 1, conflicts: [], failed_total: 0, failed: [], first_error: null, skipped_excluded: 0, skipped_tracked: 0, ...over });
/** Every transfer after the push that raised the question. */
const moves = () => mockInvoke.mock.calls
  .filter(([cmd, args]) => cmd === "sync_pull" || (cmd === "sync_push" && args.force))
  .map(([cmd, args]) => [cmd, args.relPath]);
const prompt = () => document.querySelector<HTMLElement>(".file-delete-dialog");
const choice = (name: string) => within(prompt() as HTMLElement).getByRole("button", { name }) as HTMLButtonElement;
const alertText = async () => (await waitFor(() => {
  const note = document.querySelector(".file-tree-error");
  expect(note).not.toBeNull();
  return note as HTMLElement;
})).textContent;
const closed = () => waitFor(() => expect(prompt()).toBeNull());
const CHANGED = (n: number) => `${n} skipped (changed after the push)`;
const UNREACHED = (n: number) => `${n} file(s) did not transfer: the host could not be checked`;

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  clearFileViewSnapshots();
  resetSyncStatusPasses();
  rows = {};
  meta = {};
  forced = result();
  gone = () => Promise.reject("the session dropped");
  status = () => Promise.resolve(Object.values(rows));
  fileMeta = (rel) => Promise.resolve({ rel_path: rel, base_size: 0, base_mtime: null, ...meta[rel] });
  mockInvoke.mockImplementation((cmd: string, args: Record<string, unknown> = {}) => {
    if (cmd === "sync_status") return status();
    if (cmd === "sync_file_meta") return fileMeta(args.relPath as string);
    if (cmd === "sync_transfer_preview" && args.force) return gone();
    if (cmd === "sync_push") return Promise.resolve(args.force ? forced : result({ pushed: Object.keys(rows).length ? 0 : 1, conflicts: Object.keys(rows) }));
    if (cmd === "sync_pull") return Promise.resolve({ pulled: 1 });
    if (cmd === "git_file_statuses") return Promise.resolve({});
    return Promise.resolve([]);
  });
  useProjectsStore.setState({ projects: [project] as never, activeId: "p", loaded: true });
  useTabsStore.setState({ scope: "p", tabsByScope: {} });
  useSyncStore.setState({ byProject: {} });
  useSyncConfirmStore.setState({ pending: null });
  useRemoteStatusStore.setState({ byProject: { p: { ssh: "connected", vpn: "off" } } });
});

/** Push the mirror and get asked about every file in `asked`. */
async function pushInto(...asked: ReturnType<typeof row>[]) {
  await act(async () => {
    render(
      <ProjectFilesView scope="p" projectId="p" project={project as never} projectDir="/p"
        folder="" onFolderChange={() => {}} source="local" setSource={() => {}}
        active mountTree containerClassName="test-view" view="files" />,
    );
  });
  await userEvent.click(await screen.findByRole("button", { name: /^Push .* and everything in it/ }));
  await waitFor(() => expect(useSyncConfirmStore.getState().pending).not.toBeNull());
  rows = Object.fromEntries(asked.map((r) => [r.rel_path, r]));
  await act(async () => useSyncConfirmStore.getState().proceed());
  await waitFor(() => expect(prompt()).not.toBeNull());
}

/** The question has moved on to `rel`. */
const askedAbout = (rel: string) => waitFor(() => expect(prompt()?.querySelector(".file-delete-path")?.textContent).toBe(rel));

describe("the file tree's push conflict prompt", () => {
  it.each([
    ["Keep local", "sync_push", { host_mtime: 300 }],
    ["Take host", "sync_pull", { local_mtime: 150, local_diverged: true }],
  ])("%s leaves a file alone that changed while it was asked about", async (answer, command, change) => {
    await pushInto(row("a.txt"), row("b.txt"));
    touch("a.txt", change);
    await userEvent.click(choice(answer));
    await askedAbout("b.txt");
    expect(moves()).toEqual([]);
    await userEvent.click(choice(answer));
    await closed();
    expect(moves()).toEqual([[command, "b.txt"]]);
    // Still said once the whole queue is through.
    expect(await alertText()).toBe(CHANGED(1));
  });

  it("holds a later file to how it stood when the push named it, whatever the overlay read since", async () => {
    await pushInto(row("a.txt"), row("b.txt"));
    touch("b.txt", { host_mtime: 300 });
    await act(async () => { await useSyncStore.getState().refreshStatus("p"); });
    await userEvent.click(choice("Skip"));
    await askedAbout("b.txt");
    await userEvent.click(choice("Keep local"));
    await closed();
    expect(await alertText()).toBe(CHANGED(1));
    expect(moves()).toEqual([]);
  });

  it.each([
    ["Keep local", "sync_push", "host"],
    ["Take host", "sync_pull", "local"],
  ] as const)("%s checks both copies of a file never synced, whose row says nothing of the host", async (answer, command, moved) => {
    meta = { "a.txt": { local: side(1, 1), host: side(2, 2) }, "b.txt": { local: side(1, 1), host: side(2, 2) } };
    await pushInto(fresh("a.txt"), fresh("b.txt"));
    // Same time, other bytes: the size alone says so.
    meta["a.txt"] = { ...meta["a.txt"], [moved]: side(9, moved === "host" ? 2 : 1) };
    await userEvent.click(choice(answer));
    await askedAbout("b.txt");
    await userEvent.click(choice(answer));
    await closed();
    expect(moves()).toEqual([[command, "b.txt"]]);
    expect(await alertText()).toBe(CHANGED(1));
  });

  it.each([
    ["Take host", "sync_pull", { host_mtime: 300 }, "host"],
    ["Keep local", "sync_push", { local_mtime: 150, local_diverged: true }, "local"],
  ] as const)("%s goes ahead when only the copy it takes changed: it writes over the other", async (answer, command, change, taken) => {
    meta = { "b.txt": { local: side(1, 1), host: side(2, 2) } };
    await pushInto(row("a.txt"), fresh("b.txt"));
    touch("a.txt", change);
    await userEvent.click(choice(answer));
    await askedAbout("b.txt");
    meta["b.txt"] = { ...meta["b.txt"], [taken]: side(9, 9) };
    await userEvent.click(choice(answer));
    await closed();
    expect(moves()).toEqual([[command, "a.txt"], [command, "b.txt"]]);
    expect(document.querySelector(".file-tree-error")).toBeNull();
  });

  it.each(["Keep local", "Take host"])("%s touches nothing when the files cannot be looked at", async (answer) => {
    await pushInto(row("a.txt"), row("b.txt"), fresh("c.txt"));
    status = () => Promise.reject("the session dropped");
    await userEvent.click(choice(answer));
    await askedAbout("b.txt");
    expect(await alertText()).toBe("1 file(s) did not transfer: the session dropped");
    // A read that did not reach the host is no evidence of its copy either.
    status = () => Promise.resolve(Object.values(rows));
    touch("b.txt", { host_mtime: null, host_diverged: false, host_checked: false });
    await userEvent.click(choice(answer));
    await askedAbout("c.txt");
    fileMeta = () => Promise.reject("the session dropped");
    await userEvent.click(choice(answer));
    await closed();
    expect(await alertText()).toBe("3 file(s) did not transfer: the session dropped");
    expect(moves()).toEqual([]);
  });

  it("Keep local does not take a host copy it could not look at for one that is gone", async () => {
    // `sync_file_meta` answers a host stat that failed like a file that is gone.
    const unseen = { local: side(1, 1), host: { exists: false, size: 0, mtime: null as unknown as number } };
    meta = { "a.txt": unseen, "b.txt": unseen };
    gone = () => Promise.resolve({ files: 1, overwrites: 0, exact: false });
    await pushInto(fresh("a.txt"), fresh("b.txt"));
    await userEvent.click(choice("Keep local"));
    await askedAbout("b.txt");
    expect(moves()).toEqual([]);
    expect(await alertText()).toBe(UNREACHED(1));
    // Positively gone: there is nothing to write over.
    gone = () => Promise.resolve({ files: 1, overwrites: 0, exact: true });
    await userEvent.click(choice("Keep local"));
    await closed();
    expect(moves()).toEqual([["sync_push", "b.txt"]]);
  });

  it("says that it is checking, and starts nothing before the read answers", async () => {
    await pushInto(row("a.txt"));
    let answer!: () => void;
    status = () => new Promise((resolve) => { answer = () => { status = () => Promise.resolve(Object.values(rows)); resolve(Object.values(rows)); }; });
    await userEvent.click(choice("Keep local"));
    expect(within(prompt() as HTMLElement).getByRole("status").textContent).toContain("Checking");
    expect(choice("Take host").disabled).toBe(true);
    expect(moves()).toEqual([]);
    await act(async () => answer());
    await closed();
    expect(moves()).toEqual([["sync_push", "a.txt"]]);
    expect(document.querySelector(".file-tree-error")).toBeNull();
  });

  it("gives up on a read that never answers, and does not act on it later", async () => {
    await pushInto(row("a.txt"));
    let answer!: () => void;
    status = () => new Promise((resolve) => { answer = () => resolve(Object.values(rows)); });
    const keep = choice("Keep local");
    vi.useFakeTimers();
    try {
      await act(async () => keep.click());
      await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    } finally {
      vi.useRealTimers();
    }
    await closed();
    expect(await alertText()).toBe(UNREACHED(1));
    await act(async () => answer());
    expect(moves()).toEqual([]);
  });

  it("drops what the last push said once another one runs", async () => {
    forced = result({ pushed: 0, failed_total: 1, failed: ["a.txt"], first_error: "disk full" });
    await pushInto(row("a.txt"));
    await userEvent.click(choice("Keep local"));
    await closed();
    await alertText();
    rows = {};
    await act(async () => { await useSyncStore.getState().refreshStatus("p"); });
    await userEvent.click(await screen.findByRole("button", { name: /^Push .* and everything in it/ }));
    await waitFor(() => expect(useSyncConfirmStore.getState().pending).not.toBeNull());
    await act(async () => useSyncConfirmStore.getState().proceed());
    await waitFor(() => expect(document.querySelector(".file-tree-error")?.textContent ?? "").not.toContain("disk full"));
  });

  it("says why a kept file did not reach the host", async () => {
    forced = result({ pushed: 0, failed_total: 1, failed: ["a.txt"], first_error: "disk full" });
    await pushInto(row("a.txt"));
    await userEvent.click(choice("Keep local"));
    await closed();
    expect(await alertText()).toBe("1 file(s) did not transfer: disk full");
  });
});
