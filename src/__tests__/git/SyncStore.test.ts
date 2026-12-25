/**
 * SSH-sync Phase 1 — the frontend sync store. Locks that the manifest cache
 * indexes `sync_status` rows by path, that the actions invoke the matching
 * backend commands (and refresh afterwards), and that the `sync-progress` stream
 * updates the in-flight progress / refreshes on completion.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve([])) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

import {
  useSyncStore,
  listenSyncProgress,
  resetSyncStatusPasses,
  dirSyncAggregate,
  localNewPaths,
  type SyncEntryStatus,
} from "../../stores/remote/sync";

const invokeMock = vi.mocked(invoke);
const listenMock = vi.mocked(listen);

function reset() {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue([] as never);
  useSyncStore.setState({ byProject: {}, progressByProject: {} });
  resetSyncStatusPasses();
}

describe("sync store actions", () => {
  beforeEach(reset);

  it("refreshStatus indexes rows by rel_path", async () => {
    invokeMock.mockResolvedValueOnce([
      { rel_path: "src/main.rs", is_dir: false, selected: true, state: "green" },
      { rel_path: "docs", is_dir: true, selected: true, state: "green" },
    ] as never);
    await useSyncStore.getState().refreshStatus("p1");
    const m = useSyncStore.getState().byProject["p1"];
    expect(m["src/main.rs"]).toEqual({
      state: "green",
      selected: true,
      isDir: false,
      hostDiverged: false,
      localDiverged: false,
      hostChecked: false,
    });
    expect(m["docs"].isDir).toBe(true);
  });

  it("refreshStatus maps host_diverged/local_diverged/host_checked onto the row", async () => {
    invokeMock.mockResolvedValueOnce([
      {
        rel_path: "a.txt",
        is_dir: false,
        selected: true,
        state: "amber",
        host_diverged: true,
        local_diverged: false,
        host_checked: true,
      },
      // An older backend without the fields defaults all three to false.
      { rel_path: "b.txt", is_dir: false, selected: true, state: "amber" },
    ] as never);
    await useSyncStore.getState().refreshStatus("p1");
    const m = useSyncStore.getState().byProject["p1"];
    expect(m["a.txt"].hostDiverged).toBe(true);
    expect(m["a.txt"].localDiverged).toBe(false);
    expect(m["a.txt"].hostChecked).toBe(true);
    expect(m["b.txt"].hostDiverged).toBe(false);
    expect(m["b.txt"].localDiverged).toBe(false);
    expect(m["b.txt"].hostChecked).toBe(false);
  });

  it("pull invokes sync_pull then refreshes status", async () => {
    await useSyncStore.getState().pull("p1", "src/lib.rs");
    const calls = invokeMock.mock.calls.map((c) => c[0]);
    expect(calls).toContain("sync_pull");
    expect(calls).toContain("sync_status");
    const pullArgs = invokeMock.mock.calls.find((c) => c[0] === "sync_pull")![1];
    expect(pullArgs).toEqual({ projectId: "p1", relPath: "src/lib.rs" });
  });

  it("pull and syncWholeProject return how many files landed", async () => {
    invokeMock.mockImplementation(((cmd: string) =>
      Promise.resolve(cmd === "sync_pull" ? { pulled: 2 } : [])) as never);
    expect(await useSyncStore.getState().pull("p1", "data")).toEqual({ pulled: 2 });
    expect(await useSyncStore.getState().syncWholeProject("p1")).toEqual({ pulled: 2 });
    // A bare count (an older backend) still reads.
    invokeMock.mockImplementation(((cmd: string) =>
      Promise.resolve(cmd === "sync_pull" ? 3 : [])) as never);
    expect(await useSyncStore.getState().pull("p1", "data")).toEqual({ pulled: 3 });
  });

  it("resolveAll sends the whole list as one command and collects the failures", async () => {
    invokeMock.mockImplementation(((cmd: string) => {
      if (cmd !== "sync_pull") return Promise.resolve([]);
      return Promise.resolve({ pulled: 2, failed: 1, firstError: "gone" });
    }) as never);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const paths = ["a.txt", "data/big.bin", "data/bad.txt"];
    expect(await useSyncStore.getState().resolveAll("p1", paths, "host")).toEqual({
      failed: 1,
      firstError: "gone",
    });
    const pulls = invokeMock.mock.calls.filter((c) => c[0] === "sync_pull");
    expect(pulls).toHaveLength(1);
    expect(pulls[0][1]).toEqual({ projectId: "p1", relPath: "", relPaths: paths });
    // The local side pushes the list in one go; nothing pulled, nothing reported.
    invokeMock.mockClear();
    expect(await useSyncStore.getState().resolveAll("p1", paths, "local")).toEqual({
      failed: 0,
      firstError: null,
    });
    const pushes = invokeMock.mock.calls.filter((c) => c[0] === "sync_push");
    expect(pushes).toHaveLength(1);
    expect(pushes[0][1]).toEqual({ projectId: "p1", relPath: "", force: true, relPaths: paths });
    // A push the backend refused per file (an Ok result) counts as a failure,
    // and so does an unforced file blocked by a host copy that moved.
    invokeMock.mockImplementation(((cmd: string) =>
      Promise.resolve(
        cmd === "sync_push"
          ? { pushed: 0, conflicts: ["b.txt"], failed_total: 1, failed: ["a.txt"], first_error: "denied" }
          : [],
      )) as never);
    expect(await useSyncStore.getState().resolveAll("p1", ["a.txt", "b.txt"], "local", false)).toEqual({
      failed: 2,
      firstError: "denied",
      blocked: 1,
    });
    // A command that fails whole fails every file of the list.
    invokeMock.mockImplementation(((cmd: string) =>
      cmd === "sync_push" ? Promise.reject(new Error("not connected")) : Promise.resolve([])) as never);
    expect(await useSyncStore.getState().resolveAll("p1", ["a.txt", "b.txt"], "local")).toEqual({
      failed: 2,
      firstError: "not connected",
    });
    err.mockRestore();
  });

  it("markSelected forwards the selection + dir flag", async () => {
    await useSyncStore.getState().markSelected("p1", ["a", "b"], false, true);
    const args = invokeMock.mock.calls.find((c) => c[0] === "sync_mark_selected")![1];
    expect(args).toEqual({ projectId: "p1", relPaths: ["a", "b"], selected: false, isDir: true });
  });

  it("syncWholeProject pulls the project root", async () => {
    await useSyncStore.getState().syncWholeProject("p1");
    const pull = invokeMock.mock.calls.find((c) => c[0] === "sync_pull");
    expect(pull?.[1]).toEqual({ projectId: "p1", relPath: "" });
  });

  it("a batch refreshes the status once, and asks made during a pass share the next one", async () => {
    const statusCalls = () => invokeMock.mock.calls.filter((c) => c[0] === "sync_status").length;
    await useSyncStore.getState().resolveAll("p1", ["a.txt", "b.txt", "c.txt"], "host");
    expect(statusCalls()).toBe(1);

    invokeMock.mockClear();
    const { refreshStatus } = useSyncStore.getState();
    await Promise.all([refreshStatus("p1"), refreshStatus("p1"), refreshStatus("p1"), refreshStatus("p1")]);
    expect(statusCalls()).toBe(2);
  });

  it("a status pass that never answers stops holding the next one back", async () => {
    vi.useFakeTimers();
    try {
      invokeMock.mockImplementation((() => new Promise(() => {})) as never);
      void useSyncStore.getState().refreshStatus("p1");
      void useSyncStore.getState().refreshStatus("p1");
      expect(invokeMock).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(30_000);
      void useSyncStore.getState().refreshStatus("p1");
      expect(invokeMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a stale status pass that answers late does not overwrite the newer one", async () => {
    vi.useFakeTimers();
    try {
      let answerLate: (rows: unknown) => void = () => {};
      invokeMock.mockImplementationOnce((() => new Promise((resolve) => (answerLate = resolve))) as never);
      const stale = useSyncStore.getState().refreshStatus("p1");
      vi.advanceTimersByTime(30_000);
      invokeMock.mockResolvedValue([{ rel_path: "a.txt", is_dir: false, selected: true, state: "amber" }] as never);
      await useSyncStore.getState().refreshStatus("p1");
      expect(useSyncStore.getState().byProject["p1"]["a.txt"].state).toBe("amber");
      answerLate([{ rel_path: "a.txt", is_dir: false, selected: true, state: "green" }]);
      await stale;
      expect(useSyncStore.getState().byProject["p1"]["a.txt"].state).toBe("amber");
    } finally {
      vi.useRealTimers();
    }
  });

  it("readStatus answers with the rows as they are now, and caches them", async () => {
    invokeMock.mockResolvedValue([{ rel_path: "a.txt", is_dir: false, selected: true, state: "amber", host_mtime: 7 }] as never);
    const rows = await useSyncStore.getState().readStatus("p1");
    expect(rows?.["a.txt"]).toMatchObject({ state: "amber", hostMtime: 7 });
    expect(useSyncStore.getState().byProject["p1"]["a.txt"].hostMtime).toBe(7);
  });

  it("readStatus does not take the answer of a pass that began before it was asked", async () => {
    const answers = [100, 200].map((host_mtime) => [{ rel_path: "a.txt", is_dir: false, selected: true, state: "amber", host_mtime }]);
    invokeMock.mockImplementation((() => Promise.resolve(answers.shift())) as never);
    void useSyncStore.getState().refreshStatus("p1");
    expect((await useSyncStore.getState().readStatus("p1"))?.["a.txt"].hostMtime).toBe(200);
  });

  it("readStatus says that the read failed, where refreshStatus stays quiet", async () => {
    invokeMock.mockRejectedValue(new Error("session lost") as never);
    await expect(useSyncStore.getState().refreshStatus("p1")).resolves.toBeUndefined();
    await expect(useSyncStore.getState().readStatus("p1")).rejects.toThrow("session lost");
  });

  it("readStatus gives up on a read that never answers", async () => {
    vi.useFakeTimers();
    try {
      invokeMock.mockImplementation((() => new Promise(() => {})) as never);
      const read = useSyncStore.getState().readStatus("p1");
      await vi.advanceTimersByTimeAsync(120_000);
      await expect(read).resolves.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a status pass that found nothing new keeps the cached map", async () => {
    const rows = [{ rel_path: "a.txt", is_dir: false, selected: true, state: "green" }];
    invokeMock.mockResolvedValue(rows as never);
    await useSyncStore.getState().refreshStatus("p1");
    const before = useSyncStore.getState().byProject["p1"];
    await useSyncStore.getState().refreshStatus("p1");
    expect(useSyncStore.getState().byProject["p1"]).toBe(before);
    invokeMock.mockResolvedValue([{ ...rows[0], state: "amber" }] as never);
    await useSyncStore.getState().refreshStatus("p1");
    expect(useSyncStore.getState().byProject["p1"]).not.toBe(before);
  });

  it("push forwards force + returns conflicts", async () => {
    invokeMock.mockResolvedValueOnce({
      pushed: 1,
      conflicts: ["a.txt"],
      skipped_excluded: 2,
    } as never);
    const res = await useSyncStore.getState().push("p1", "a.txt", false);
    // The result passes through untouched — `skipped_excluded` included, so the
    // "N excluded" report reads the backend's own count.
    expect(res).toEqual({ pushed: 1, conflicts: ["a.txt"], skipped_excluded: 2 });
    const args = invokeMock.mock.calls.find((c) => c[0] === "sync_push")![1];
    expect(args).toEqual({ projectId: "p1", relPath: "a.txt", force: false });
    // It refreshes status afterwards.
    expect(invokeMock.mock.calls.some((c) => c[0] === "sync_status")).toBe(true);
  });

  // The marker has to be on screen the moment the backend accepted it: the
  // refresh behind it re-stats every selected file over the pooled SFTP session
  // and can be blocked for minutes by an in-flight push, which is exactly when
  // "Exclude from sync" looked like a menu item that did nothing.
  it("setExcluded marks the path before sync_status answers", async () => {
    // A refresh that never resolves stands in for one queued behind a transfer.
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "sync_status" ? new Promise(() => {}) : Promise.resolve(undefined),
    );
    void useSyncStore.getState().setExcluded("p1", ["data/raw"], true);
    await Promise.resolve();
    await Promise.resolve();
    const row = useSyncStore.getState().byProject["p1"]?.["data/raw"];
    expect(row?.excluded).toBe(true);
    // `sync_set_excluded` marks every path a directory and clears auto-sync;
    // the cache has to say the same, or the tree's ✕ and ⟳ disagree with it.
    expect(row?.isDir).toBe(true);
    expect(row?.auto).toBe(false);
  });

  it("setExcluded(false) lifts the marker on an existing row", async () => {
    useSyncStore.setState({
      byProject: {
        p1: {
          "data/raw": {
            state: "green",
            selected: true,
            isDir: true,
            auto: false,
            excluded: true,
            hostMtime: null,
            localMtime: null,
            hostDiverged: false,
            localDiverged: false,
            hostChecked: false,
          },
        },
      },
    });
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "sync_status" ? new Promise(() => {}) : Promise.resolve(undefined),
    );
    void useSyncStore.getState().setExcluded("p1", ["data/raw"], false);
    await Promise.resolve();
    await Promise.resolve();
    const row = useSyncStore.getState().byProject["p1"]?.["data/raw"];
    expect(row?.excluded).toBe(false);
    // Lifting an exclusion restores no auto-sync — the backend's `auto_off`
    // stays set, so re-arming it is the user's own second action.
    expect(row?.auto).toBe(false);
    expect(row?.state).toBe("green");
  });

  it("setAuto on lifts the path's own exclusion, off leaves it", async () => {
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "sync_status" ? new Promise(() => {}) : Promise.resolve(undefined),
    );
    // The giant-folder prompt's standing answer: excluded, auto off.
    useSyncStore.setState({
      byProject: {
        p1: {
          data: {
            state: "none",
            selected: false,
            isDir: true,
            auto: false,
            excluded: true,
            hostMtime: null,
            localMtime: null,
            hostDiverged: false,
            localDiverged: false,
            hostChecked: false,
          },
        },
      },
    });
    void useSyncStore.getState().setAuto("p1", ["data"], true, true);
    await Promise.resolve();
    await Promise.resolve();
    // The backend clears `excluded` on auto-on (the two markers cannot coexist —
    // an excluded entry stays excluded whatever its auto flag says); the cache
    // must say the same or the row keeps its "Include in sync" label.
    const on = useSyncStore.getState().byProject["p1"]?.["data"];
    expect(on?.auto).toBe(true);
    expect(on?.excluded).toBe(false);

    void useSyncStore.getState().setAuto("p1", ["data"], false, true);
    await Promise.resolve();
    await Promise.resolve();
    const off = useSyncStore.getState().byProject["p1"]?.["data"];
    expect(off?.auto).toBe(false);
    expect(off?.excluded).toBe(false);
  });

  it("setAuto marks the path before sync_status answers", async () => {
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "sync_status" ? new Promise(() => {}) : Promise.resolve(undefined),
    );
    void useSyncStore.getState().setAuto("p1", ["data"], true, true);
    await Promise.resolve();
    await Promise.resolve();
    expect(useSyncStore.getState().byProject["p1"]?.["data"]?.auto).toBe(true);
  });
});

describe("dirSyncAggregate", () => {
  const row = (partial: Partial<SyncEntryStatus>): SyncEntryStatus => ({
    state: "green",
    selected: true,
    isDir: false,
    auto: false,
    excluded: false,
    hostMtime: null,
    localMtime: null,
    hostDiverged: false,
    localDiverged: false,
    hostChecked: false,
    ...partial,
  });

  it("a green file plus a 'none' sibling still reads all-green", () => {
    // The "none" row (untracked / deselected / excluded) must not vote — it used
    // to pin allGreen false forever, leaving the folder's push button red after
    // a successful push.
    const agg = dirSyncAggregate({
      "dir/a.txt": row({ state: "green" }),
      "dir/b.txt": row({ state: "none", selected: false }),
    });
    expect(agg["dir"]).toEqual({ any: true, allGreen: true, anyNew: false });
  });

  it("an amber descendant breaks allGreen", () => {
    const agg = dirSyncAggregate({
      "dir/sub/a.txt": row({ state: "amber" }),
      "dir/b.txt": row({ state: "green" }),
    });
    expect(agg["dir"]).toEqual({ any: true, allGreen: false, anyNew: false });
    expect(agg["dir/sub"]).toEqual({ any: true, allGreen: false, anyNew: false });
  });

  it("a folder with only 'none' descendants is absent from the aggregate", () => {
    const agg = dirSyncAggregate({
      "dir/a.txt": row({ state: "none", selected: false }),
    });
    expect(agg["dir"]).toBeUndefined();
  });

  it("rolls up onto the root, which has no row of its own", () => {
    // The tree head's folder-level slot reads agg[""] for the project root — the
    // one folder that is never an entry in any listing, and where the pull/push
    // control was therefore missing entirely.
    const agg = dirSyncAggregate({
      "top.txt": row({ state: "green" }),
      "dir/a.txt": row({ state: "green" }),
    });
    expect(agg[""]).toEqual({ any: true, allGreen: true, anyNew: false });
    expect(dirSyncAggregate({ "dir/a.txt": row({ state: "amber" }) })[""]).toEqual({
      any: true,
      allGreen: false,
      anyNew: false,
    });
  });

  it("dir rows do not vote", () => {
    // A directory's own entry is authoritative at the lookup site; it must not
    // feed the roll-up (a backend dir row is always green anyway).
    const agg = dirSyncAggregate({
      "dir/sub": row({ isDir: true, state: "green" }),
    });
    expect(agg["dir"]).toBeUndefined();
  });

  it("a NEW local-only file sets anyNew without breaking allGreen or any", () => {
    // `localnew` must not vote amber (the folder wants the actionable upload
    // affordance, not the inert ± marker) and must not set `any` either: a
    // folder with ONLY new files keeps any:false → state "none" → the red push
    // button, exactly what it showed before the state existed.
    const agg = dirSyncAggregate({
      "dir/a.txt": row({ state: "green" }),
      "dir/new.yml": row({ state: "localnew", selected: false }),
      "only-new/b.yml": row({ state: "localnew", selected: false }),
    });
    expect(agg["dir"]).toEqual({ any: true, allGreen: true, anyNew: true });
    expect(agg["only-new"]).toEqual({ any: false, allGreen: true, anyNew: true });
    expect(agg[""]).toEqual({ any: true, allGreen: true, anyNew: true });
  });
});

describe("localNewPaths", () => {
  const row = (partial: Partial<SyncEntryStatus>): SyncEntryStatus => ({
    state: "green",
    selected: true,
    isDir: false,
    auto: false,
    excluded: false,
    hostMtime: null,
    localMtime: null,
    hostDiverged: false,
    localDiverged: false,
    hostChecked: false,
    ...partial,
  });

  it("returns only localnew rows, sorted; separate from the amber list", () => {
    // A new file has one side only (upload or ignore) — mixing it into the
    // amber list would offer merge/take-remote actions with nothing to act on.
    const map = {
      "b/new.yml": row({ state: "localnew", selected: false }),
      "a/new.yml": row({ state: "localnew", selected: false }),
      "c/diverged.txt": row({ state: "amber" }),
      "d/ok.txt": row({ state: "green" }),
    };
    expect(localNewPaths(map)).toEqual(["a/new.yml", "b/new.yml"]);
    expect(localNewPaths(undefined)).toEqual([]);
  });
});

describe("sync-progress subscription", () => {
  beforeEach(() => {
    reset();
    listenMock.mockClear();
  });

  it("tracks in-flight progress and clears + refreshes on done", async () => {
    let handler: ((ev: { payload: unknown }) => void) | null = null;
    listenMock.mockImplementationOnce((_evt, cb) => {
      handler = cb as typeof handler;
      return Promise.resolve(() => {});
    });
    await listenSyncProgress();
    expect(handler).toBeTruthy();

    handler!({ payload: { project_id: "p1", phase: "file", rel_path: "a.txt", done: 1, total: 3 } });
    expect(useSyncStore.getState().progressByProject["p1"]).toEqual({ rel: "a.txt", done: 1, total: 3 });

    handler!({ payload: { project_id: "p1", phase: "done", rel_path: "", done: 3, total: 3 } });
    expect(useSyncStore.getState().progressByProject["p1"]).toBeNull();
    // The done event triggers a status refresh.
    expect(invokeMock.mock.calls.some((c) => c[0] === "sync_status")).toBe(true);
  });
});
