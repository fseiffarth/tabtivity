/**
 * What **Submit job** checks before a job reaches the cluster: where the script is
 * on the host, and whether the host holds the code this machine does. A job runs
 * the host's copy, so a commit that has not crossed (or an edit that was never
 * committed) is code the job will not have.
 *
 * Everything here reads local state; the one host call is the Git sync the user
 * picks.
 */
import { invoke } from "@tauri-apps/api/core";
import { relativePathWithin } from "../../paths";
import { joinRemotePath } from "../../projects/scaffold";
import type { useT } from "../../i18n";
import { localPending, type LocalPending, type LockstepStatus } from "../../gitLockstep";
import type { UntestedId } from "../../untested";
import { isHostPinned } from "../../projectTabHost";
import { resolveLocalMirror, type ProjectEntry } from "../../../types";

type T = ReturnType<typeof useT>;
/** The part of the caller's `useDialogs()` this asks through. */
export interface SubmitDialogs {
  chooseOption(spec: {
    title: string;
    body: string;
    options: { id: string; label: string; detail?: string; current?: boolean }[];
    untested?: UntestedId;
  }): Promise<string | null>;
  confirmAction(spec: { title: string; body: string; confirmLabel: string }): Promise<boolean>;
  showMessage(spec: { title: string; body: string; error?: boolean }): Promise<void>;
}

export type ScriptOnHost =
  /** `rel` is the project-relative path; `mirror` = the viewer showed the local copy. */
  | { ok: true; path: string; rel: string; mirror: boolean }
  | { ok: false };

/** The host path of a remote project's script: a host path as it is, a path in the
 *  local copy as its twin on the host. Neither: not a script of this project. */
export function scriptOnHost(
  file: string,
  remoteRoot: string,
  mirror: string | null,
): ScriptOnHost {
  const onHost = relativePathWithin(remoteRoot, file);
  if (onHost) return { ok: true, path: file, rel: onHost, mirror: false };
  const inMirror = mirror ? relativePathWithin(mirror, file) : null;
  if (inMirror) return { ok: true, path: joinRemotePath(remoteRoot, inMirror), rel: inMirror, mirror: true };
  return { ok: false };
}

export interface SubmitConcerns {
  /** Why the host may not hold this machine's commits; `null` = it does. */
  behind: "never" | "ahead" | "outOfStep" | null;
  ahead: number;
  detail: string;
  uncommitted: number;
  /** The local copy's script is not in Git, so no sync carries it. */
  untracked: boolean;
}

/** What to say about a submit. Git sync off says nothing: nothing is promised. */
export function submitConcerns(p: LocalPending, mirror: boolean): SubmitConcerns {
  const none: SubmitConcerns = { behind: null, ahead: 0, detail: "", uncommitted: 0, untracked: false };
  if (!p.enabled) return none;
  const ahead = p.ahead ?? 0;
  const behind =
    p.status === "neverSynced"
      ? "never"
      : ahead > 0
        ? "ahead"
        : p.status !== "synchronized" || p.ahead === null
          ? "outOfStep"
          : null;
  return {
    behind,
    ahead,
    detail: p.detail ?? "",
    uncommitted: p.uncommitted ?? 0,
    untracked: mirror && p.tracked === false,
  };
}

/** The sentences under the question, one line each. */
function concernLines(t: T, c: SubmitConcerns): string[] {
  const lines: string[] = [];
  if (c.behind === "never") lines.push(t("slurmSubmit.neverSynced"));
  if (c.behind === "ahead") {
    lines.push(t(c.ahead === 1 ? "slurmSubmit.aheadOne" : "slurmSubmit.aheadMany", { count: c.ahead }));
  }
  if (c.behind === "outOfStep") lines.push(t("slurmSubmit.outOfStep", { detail: c.detail || "—" }));
  if (c.uncommitted > 0) {
    lines.push(
      t(c.uncommitted === 1 ? "slurmSubmit.uncommittedOne" : "slurmSubmit.uncommittedMany", {
        count: c.uncommitted,
      }),
    );
  }
  if (c.untracked) lines.push(t("slurmSubmit.untracked"));
  return lines;
}

/**
 * Where to submit `file` from, after asking what has to be asked; `null` = do not.
 * A local or remote-only project has one tree, so its path goes through unasked.
 */
export async function prepareSlurmSubmit(opts: {
  file: string;
  project: ProjectEntry | undefined;
  t: T;
  dialogs: SubmitDialogs;
}): Promise<string | null> {
  const { file, project, t, dialogs } = opts;
  if (!project?.remote || isHostPinned(project)) return file;

  const script = scriptOnHost(file, project.remote.remote_path, resolveLocalMirror(project));
  if (!script.ok) {
    await dialogs.showMessage({
      title: t("slurmSubmit.failedTitle"),
      body: t("slurmSubmit.outsideProject", { path: file }),
      error: true,
    });
    return null;
  }

  let concerns: SubmitConcerns;
  try {
    concerns = submitConcerns(await localPending(project.id, script.rel), script.mirror);
  } catch (e) {
    // Not knowing is not "in step": ask, with the reason.
    concerns = { behind: "outOfStep", ahead: 0, detail: String(e), uncommitted: 0, untracked: false };
  }
  const body = concernLines(t, concerns).join("\n");
  if (!body) return script.path;

  if (concerns.behind === null) {
    const go = await dialogs.confirmAction({
      title: t("slurmSubmit.title"),
      body,
      confirmLabel: t("slurmSubmit.anyway"),
    });
    return go ? script.path : null;
  }

  const answer = await dialogs.chooseOption({
    title: t("slurmSubmit.title"),
    body,
    options: [
      { id: "sync", label: t("slurmSubmit.syncFirst"), detail: t("slurmSubmit.syncFirstDetail"), current: true },
      { id: "anyway", label: t("slurmSubmit.anyway"), detail: t("slurmSubmit.anywayDetail") },
    ],
    untested: "slurmSubmit.check",
  });
  if (answer === "anyway") return script.path;
  if (answer !== "sync") return null;

  // A pass that did not end in step must not be followed by the job it was for.
  let failure: string | null;
  try {
    const state = await invoke<{ status: LockstepStatus; detail: string | null }>("git_peer_sync_now", {
      projectId: project.id,
    });
    failure = state.status === "synchronized" ? null : state.detail || state.status;
    if (failure === null) {
      const after = await localPending(project.id, script.rel);
      if (submitConcerns(after, script.mirror).behind !== null) failure = t("slurmSubmit.stillBehind");
    }
  } catch (e) {
    failure = String(e);
  }
  if (failure === null) return script.path;
  await dialogs.showMessage({
    title: t("slurmSubmit.failedTitle"),
    body: t("slurmSubmit.syncFailed", { detail: failure }),
    error: true,
  });
  return null;
}
