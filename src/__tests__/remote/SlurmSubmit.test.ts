/**
 * What **Submit job** asks before a job reaches the cluster
 * (`lib/remote/hpc/slurmSubmit`): a job runs the host's copy, so code that is only
 * here must be said, and a sync that did not end in step is never followed by the
 * job it was for.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

import { prepareSlurmSubmit, scriptOnHost, submitConcerns } from "../../lib/remote/hpc/slurmSubmit";
import { lockstepPill, type LocalPending } from "../../lib/gitLockstep";
import type { ProjectEntry } from "../../types";

const HOST = "/lustre/ws/ada-demo/app";
const MIRROR = "/home/ada/projects-ssh/app";
const IN_STEP: LocalPending = {
  enabled: true,
  status: "synchronized",
  detail: null,
  ahead: 0,
  uncommitted: 0,
  tracked: true,
};

describe("scriptOnHost", () => {
  it("keeps a host path and maps the local copy's", () => {
    expect(scriptOnHost(`${HOST}/jobs/a.slurm`, HOST, MIRROR)).toEqual({
      ok: true, path: `${HOST}/jobs/a.slurm`, rel: "jobs/a.slurm", mirror: false,
    });
    expect(scriptOnHost(`${MIRROR}/jobs/a.slurm`, HOST, MIRROR)).toEqual({
      ok: true, path: `${HOST}/jobs/a.slurm`, rel: "jobs/a.slurm", mirror: true,
    });
    expect(scriptOnHost("C:\\Users\\ada\\app\\jobs\\a.slurm", HOST, "C:\\Users\\ada\\app")).toMatchObject({
      ok: true, path: `${HOST}/jobs/a.slurm`, mirror: true,
    });
  });

  it("refuses a path in neither, a sibling that shares a prefix included", () => {
    for (const path of [`${MIRROR}-old/a.slurm`, `${HOST}2/a.slurm`, `${MIRROR}/../other/a.slurm`, "/etc/a.slurm", MIRROR]) {
      expect(scriptOnHost(path, HOST, MIRROR)).toEqual({ ok: false });
    }
    expect(scriptOnHost(`${MIRROR}/a.slurm`, HOST, null)).toEqual({ ok: false });
  });
});

describe("submitConcerns", () => {
  it("is silent in step, and with Git sync off", () => {
    expect(submitConcerns(IN_STEP, true)).toMatchObject({ behind: null, uncommitted: 0, untracked: false });
    expect(submitConcerns({ ...IN_STEP, enabled: false, ahead: 3, uncommitted: 2, tracked: false }, true)).toMatchObject({
      behind: null, uncommitted: 0, untracked: false,
    });
  });

  it("names why the host may lack this machine's code", () => {
    expect(submitConcerns({ ...IN_STEP, ahead: 2 }, false)).toMatchObject({ behind: "ahead", ahead: 2 });
    expect(submitConcerns({ ...IN_STEP, status: "neverSynced", ahead: null }, false).behind).toBe("never");
    expect(submitConcerns({ ...IN_STEP, status: "desynchronized" }, false).behind).toBe("outOfStep");
    expect(submitConcerns({ ...IN_STEP, status: "disconnected" }, false).behind).toBe("outOfStep");
    // Unknown is not zero.
    expect(submitConcerns({ ...IN_STEP, ahead: null }, false).behind).toBe("outOfStep");
  });

  it("a script outside Git matters only when the local copy's was submitted", () => {
    expect(submitConcerns({ ...IN_STEP, tracked: false }, true).untracked).toBe(true);
    expect(submitConcerns({ ...IN_STEP, tracked: false }, false).untracked).toBe(false);
    expect(submitConcerns({ ...IN_STEP, tracked: null }, true).untracked).toBe(false);
  });
});

describe("prepareSlurmSubmit", () => {
  const project = { id: "p", mirror: MIRROR, remote: { host: "login.example", remote_path: HOST } } as unknown as ProjectEntry;
  const t = ((key: string, params?: Record<string, unknown>) =>
    params ? `${key} ${JSON.stringify(params)}` : key) as never;
  let pending: LocalPending[];
  let synced: unknown;
  const dialogs = { chooseOption: vi.fn(), confirmAction: vi.fn(), showMessage: vi.fn() };
  const run = (file = `${MIRROR}/a.slurm`, p: ProjectEntry | undefined = project) =>
    prepareSlurmSubmit({ file, project: p, t, dialogs: dialogs as never });

  beforeEach(() => {
    vi.resetAllMocks();
    pending = [IN_STEP];
    synced = { status: "synchronized", detail: null };
    dialogs.showMessage.mockResolvedValue(undefined);
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "git_peer_local_pending") return Promise.resolve(pending.length > 1 ? pending.shift() : pending[0]);
      if (cmd === "git_peer_sync_now") return synced instanceof Error ? Promise.reject(synced) : Promise.resolve(synced);
      return Promise.resolve(null);
    });
  });

  it("a local and a remote-only project submit as before, unasked", async () => {
    expect(await run("/p/a.slurm", { id: "l" } as ProjectEntry)).toBe("/p/a.slurm");
    const pinned = { ...project, remote: { ...project.remote, remote_only: true } } as unknown as ProjectEntry;
    expect(await run("/anywhere/a.slurm", pinned)).toBe("/anywhere/a.slurm");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("in step: the local copy's script submits its host twin without a question", async () => {
    expect(await run()).toBe(`${HOST}/a.slurm`);
    expect(invoke).toHaveBeenCalledWith("git_peer_local_pending", { projectId: "p", rel: "a.slurm" });
    expect(dialogs.chooseOption).not.toHaveBeenCalled();
    expect(dialogs.confirmAction).not.toHaveBeenCalled();
  });

  it("a script in neither folder is refused, and says so", async () => {
    expect(await run("/tmp/a.slurm")).toBeNull();
    expect(dialogs.showMessage.mock.calls[0][0].body).toContain("outsideProject");
  });

  it("ahead: anyway submits, cancel does not, neither syncs", async () => {
    pending = [{ ...IN_STEP, ahead: 2, uncommitted: 1 }];
    dialogs.chooseOption.mockResolvedValueOnce("anyway");
    expect(await run()).toBe(`${HOST}/a.slurm`);
    const { body, options } = dialogs.chooseOption.mock.calls[0][0];
    expect(body).toContain("aheadMany");
    expect(body).toContain("uncommittedOne");
    expect(options.map((o: { id: string }) => o.id)).toEqual(["sync", "anyway"]);
    dialogs.chooseOption.mockResolvedValueOnce(null);
    expect(await run()).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith("git_peer_sync_now", expect.anything());
  });

  it("sync and submit: only once the sync ended in step and nothing is left here", async () => {
    dialogs.chooseOption.mockResolvedValue("sync");
    pending = [{ ...IN_STEP, status: "neverSynced", ahead: null }, IN_STEP];
    expect(await run()).toBe(`${HOST}/a.slurm`);

    for (const bad of [
      { status: "desynchronized", detail: "Diverged: main" },
      { status: "disconnected", detail: "Not connected" },
      { status: "neverSynced", detail: null },
      new Error("busy"),
    ]) {
      synced = bad;
      pending = [{ ...IN_STEP, ahead: 1 }, IN_STEP];
      dialogs.showMessage.mockClear();
      expect(await run()).toBeNull();
      expect(dialogs.showMessage.mock.calls[0][0].body).toContain("syncFailed");
    }

    synced = { status: "synchronized", detail: null };
    pending = [{ ...IN_STEP, ahead: 1 }, { ...IN_STEP, ahead: 1 }];
    expect(await run()).toBeNull();
  });

  it("only uncommitted changes: said, and the user's call", async () => {
    pending = [{ ...IN_STEP, uncommitted: 3 }];
    dialogs.confirmAction.mockResolvedValueOnce(true);
    expect(await run()).toBe(`${HOST}/a.slurm`);
    expect(dialogs.confirmAction.mock.calls[0][0].body).toContain("uncommittedMany");
    dialogs.confirmAction.mockResolvedValueOnce(false);
    expect(await run()).toBeNull();
  });

  it("a check that fails asks rather than passing for in step", async () => {
    invoke.mockRejectedValueOnce("no such command");
    dialogs.chooseOption.mockResolvedValueOnce(null);
    expect(await run()).toBeNull();
    expect(dialogs.chooseOption.mock.calls[0][0].body).toContain("no such command");
  });
});

describe("lockstepPill", () => {
  it("is green only for a pass that saw both sides, with nothing made here since", () => {
    expect(lockstepPill("synchronized", 0).color).toBe("var(--success)");
    expect(lockstepPill("synchronized", null).color).toBe("var(--success)");
    expect(lockstepPill("neverSynced", null)).toEqual({ key: "gitHistory.statusNeverSynced", color: "var(--text-muted)" });
    expect(lockstepPill("synchronized", 1)).toMatchObject({ key: "gitHistory.aheadOne", count: 1, color: "var(--warning)" });
    expect(lockstepPill("synchronized", 4)).toMatchObject({ key: "gitHistory.aheadMany", count: 4 });
    // A red state keeps its own story.
    expect(lockstepPill("desynchronized", 4).key).toBe("gitHistory.statusDesynchronized");
  });
});
