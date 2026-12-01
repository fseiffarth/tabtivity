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
