/**
 * Git sync (lockstep) as the window sees it: the status words and the local-only
 * question "what does this machine hold that the host does not".
 */
import { invoke } from "@tauri-apps/api/core";
import type { TranslationKey } from "./i18n";

/** Mirrors `services::git_peer::SyncStatus`. */
export type LockstepStatus =
  | "synchronized"
  | "syncing"
  | "desynchronized"
  /** #28p D4: the SSH pool is cold, so nothing is known about the host — and, crucially,
   *  nothing is claimed. This used to render as a green "synchronized". */
  | "disconnected"
  /** No pass has seen a commit on both sides yet. Not red: nothing went wrong. */
  | "neverSynced";

/** Mirrors `services::git_peer::UntrackedBlock`: untracked files on one side that
 *  stopped a fast-forward and could not be proven disposable. */
export interface UntrackedBlock {
  /** The files are on the host (the fast-forward ran local → host). */
  onHost: boolean;
  branch: string;
  paths: string[];
}

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;
type Confirm = (spec: {
  title: string;
  body: string;
  confirmLabel?: string;
  danger?: boolean;
}) => Promise<boolean>;

/**
 * Back up and replace: name the blocking files, and on yes stash them on their side
 * and retry the fast-forward (`git_peer_replace_untracked`). Resolves to the new
 * lockstep state, or `null` when the user said no; rejects with the backend's reason.
 */
export async function confirmReplaceUntracked<S>(
  projectId: string,
  block: UntrackedBlock,
  confirmAction: Confirm,
  t: Translate,
): Promise<S | null> {
  const side = t(block.onHost ? "gitHistory.authorityRemoteHost" : "gitHistory.authorityLocalMirror");
  const list = block.paths.slice(0, 10).join("\n  ");
  const more =
    block.paths.length > 10 ? t("gitHistory.andMore", { count: block.paths.length - 10 }) : "";
  const ok = await confirmAction({
    title: t("gitHistory.replaceUntrackedDialogTitle"),
    body: t("gitHistory.confirmReplaceUntracked", {
      count: block.paths.length,
      side,
      list,
      more,
      branch: block.branch,
    }),
    confirmLabel: t("gitHistory.replaceUntrackedAction"),
  });
  if (!ok) return null;
  return invoke<S>("git_peer_replace_untracked", { projectId });
}

/** Mirrors `services::git_peer::LocalPending`. */
export interface LocalPending {
  enabled: boolean;
  status: LockstepStatus;
  detail: string | null;
  /** Commits here the host's last seen checkout lacks; `null` = not known. */
  ahead: number | null;
  /** Tracked files changed here and not committed; `null` = not known. */
  uncommitted: number | null;
  /** Whether Git tracks the file asked about; `null` = none was, or not known. */
  tracked: boolean | null;
}

/** What only this machine holds, from local git alone: no host is asked. */
export function localPending(projectId: string, rel?: string): Promise<LocalPending> {
  return invoke<LocalPending>("git_peer_local_pending", { projectId, rel: rel ?? null });
}

/** The status pill: its text and colour. On a host nothing polls (tagged HPC) a green
 *  from the last pass says nothing about a commit made since, so `ahead` — commits
 *  made here since — takes its place; pass `null` anywhere else. */
export function lockstepPill(
  status: LockstepStatus,
  ahead: number | null,
): { key: TranslationKey; count?: number; color: string } {
  if (status === "synchronized" && ahead !== null && ahead > 0) {
    return {
      key: ahead === 1 ? "gitHistory.aheadOne" : "gitHistory.aheadMany",
      count: ahead,
      color: "var(--warning)",
    };
  }
  switch (status) {
    case "synchronized":
      return { key: "gitHistory.statusSynchronized", color: "var(--success)" };
    case "syncing":
      return { key: "gitHistory.statusSyncing", color: "var(--warning)" };
    case "disconnected":
      return { key: "gitHistory.statusDisconnected", color: "var(--text-muted)" };
    case "neverSynced":
      return { key: "gitHistory.statusNeverSynced", color: "var(--text-muted)" };
    case "desynchronized":
      return { key: "gitHistory.statusDesynchronized", color: "var(--danger)" };
  }
}
