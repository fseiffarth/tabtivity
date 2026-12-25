import { invoke } from "@tauri-apps/api/core";
import { MOBILE_HOST_KEY } from "./brand";
import { primaryTargetOf } from "./remote/carefulHost";
import { hostUnread, rowStamp, stillStands, type DivergedOp } from "./remote/divergedRows";
import { isHpcHost } from "./remote/hpc/hpcHost";
import { sha256Hex } from "./sha256";
import { useProjectsStore } from "../stores/projects";
import { useRemoteStatusStore } from "../stores/remote/remoteStatus";
import { useSettingsStore } from "../stores/settings";
import { amberPaths, localNewPaths, useSyncStore, type SyncEntryStatus, type SyncResolveOutcome } from "../stores/remote/sync";
import type { SyncTransferPreview } from "../stores/remote/syncConfirm";

/**
 * The window's half of the phone's Diverged list (`mobile_control::diverged`):
 * it holds the SSH session, so the status pass, the previews and the transfers
 * all run here, over the commands and the store the orange view itself uses.
 * Project-relative paths only; why a command failed stays on this side, since
 * the backend's sentences may name a full path.
 */

export interface MobileDivergedFile {
  rel: string;
  state: "amber" | "localnew";
  host_mtime: number | null;
  local_mtime: number | null;
  host_diverged: boolean;
  local_diverged: boolean;
  host_checked: boolean;
}

export type MobileSyncOp = DivergedOp;
/** The ops a preview prices: all but `forget`. */
export type MobilePreviewOp = Exclude<MobileSyncOp, "forget">;

/** A refusal the window repeats from the sidecar, by code (the sidecar maps
 *  each to its own answer): `sync_off`, `hpc_host`, `preview_stale`, and
 *  `sync_failed` for a status it could not read. */
export interface MobileSyncRefusal {
  status: "error";
  code: "sync_off" | "hpc_host" | "preview_stale" | "sync_failed";
  message: string;
}

function refusal(code: MobileSyncRefusal["code"], message: string): MobileSyncRefusal {
  return { status: "error", code, message };
}

export interface MobileSyncPreview {
  files: number;
  bytes: number;
  overwrites: number;
  destructive: string[];
  destructive_total: number;
  conflicts: number;
  tracked: number;
  exact: boolean;
}

/** How long a list waits on the status pass before it goes out with the last
 *  known rows; the pass still lands in the store for the next. Under the
 *  sidecar's `SyncDiverged` deadline. */
const STATUS_WAIT_MS = 8_000;
/** How long a preview or an act waits on it. Longer than a list, since past this
 *  it is refused, not answered from the last known rows; under the window's
 *  `SyncPreview` deadline, with room left to price the transfer. */
const ACT_STATUS_WAIT_MS = 15_000;
/** The project screen's count refreshes at most this often. */
export const MOBILE_SYNC_PROBE_MS = 30_000;
/** A diff's longest answer, in characters: more than a phone reads. */
export const MOBILE_DIFF_CAP = 256 * 1024;

const lastProbe = new Map<string, number>();

function statusOf(projectId: string): Record<string, SyncEntryStatus> | undefined {
  return useSyncStore.getState().byProject[projectId];
}

/** The status pass for a list, bounded: the last known rows when it is late or
 *  failed. Never for an act (`checkedStatus`). */
async function freshStatus(projectId: string): Promise<Record<string, SyncEntryStatus>> {
  lastProbe.set(projectId, Date.now());
  const pass = useSyncStore.getState().refreshStatus(projectId);
  await Promise.race([pass, new Promise((resolve) => setTimeout(resolve, STATUS_WAIT_MS))]);
  return statusOf(projectId) ?? {};
}

/** The status an act may rest on: read from now on, or null when the read failed
 *  or is late. The last known rows are no substitute: a preview's fingerprint of
 *  those very rows would match them, and the act would run unchecked. */
async function checkedStatus(projectId: string): Promise<Record<string, SyncEntryStatus> | null> {
  lastProbe.set(projectId, Date.now());
  const read = useSyncStore.getState().readStatus(projectId).catch((error: unknown) => {
    console.error(`mobile sync: status not read: ${String(error)}`);
    return null;
  });
  return Promise.race([read, new Promise<null>((resolve) => setTimeout(() => resolve(null), ACT_STATUS_WAIT_MS))]);
}

const UNREAD = refusal("sync_failed", "The files could not be checked against the host");

/** The project screen's count: what the last pass found, no wait. A project
 *  the desktop has no status for gets one for the next answer. */
export function divergedCount(projectId: string | undefined, now = Date.now()): number | undefined {
  if (!projectId) return undefined;
  // No timed pass on an HPC-tagged host (`hpc_hosts` gates background work, as
  // for the desktop tree's tick): opening the list still asks, by gesture.
  if (!onHpcHost(projectId) && now - (lastProbe.get(projectId) ?? 0) >= MOBILE_SYNC_PROBE_MS) {
    lastProbe.set(projectId, now);
    void useSyncStore.getState().refreshStatus(projectId);
  }
  const status = statusOf(projectId);
  return status ? amberPaths(status).length + localNewPaths(status).length : undefined;
}

/** Whether the window reaches the host. The lamp alone will not do: it is
 *  forgotten when the desktop switches away from a project whose session stays
 *  up, and a pass that stat'd any file on the host has its own answer. */
function hostReached(projectId: string, status: Record<string, SyncEntryStatus>): boolean {
  return useRemoteStatusStore.getState().byProject[projectId]?.ssh === "connected"
    || Object.values(status).some((entry) => entry.hostChecked);
}

export async function divergedList(projectId: string) {
  const status = await freshStatus(projectId);
  const row = (state: MobileDivergedFile["state"]) => (rel: string): MobileDivergedFile => {
    const entry = status[rel];
    return {
      rel,
      state,
      host_mtime: entry.hostMtime,
      local_mtime: entry.localMtime,
      host_diverged: entry.hostDiverged,
      local_diverged: entry.localDiverged,
      host_checked: entry.hostChecked,
    };
  };
  return {
    status: "diverged" as const,
    connected: hostReached(projectId, status),
    files: [...amberPaths(status).map(row("amber")), ...localNewPaths(status).map(row("localnew"))],
  };
}

/** Whether the phone may resolve at all: `project_sync`, which only counts
 *  while `project_files` is on. The sidecar checks both per request; the
 *  bridge is reachable without going through it, so this repeats them. Unset
 *  settings read as off. */
export function syncWritesOpen(): boolean {
  const host = useSettingsStore.getState().settings?.[MOBILE_HOST_KEY];
  return host?.project_files === true && host?.project_sync === true;
}

/** Whether the project's primary host is HPC-tagged. */
function onHpcHost(projectId: string): boolean {
  const settings = useSettingsStore.getState().settings;
  const target = primaryTargetOf(useProjectsStore.getState().projects.find((entry) => entry.id === projectId));
  return !!settings && !!target && isHpcHost(settings, target);
}

/** Whether a delete (of the host account's copy or the mirror's) from the
 *  phone is refused for this project: its primary host is HPC-tagged. Only
 *  `hpc_hosts` counts (user decision 2026-11-06): "careful" is the default of
 *  every remote host, so refusing on it would refuse everywhere, and
 *  `hpc_hosts` outranks `careful_hosts` anyway. A project the window cannot
 *  place is refused too. */
export function phoneDeleteRefused(projectId: string): boolean {
  const settings = useSettingsStore.getState().settings;
  const project = useProjectsStore.getState().projects.find((entry) => entry.id === projectId);
  const target = primaryTargetOf(project);
  if (!settings || !target) return true;
  return isHpcHost(settings, target);
}

/** The refusal that applies to `op` on this project before anything is read or
 *  moved, or `undefined`. */
function blocked(projectId: string, op: MobileSyncOp): MobileSyncRefusal | undefined {
  if (!syncWritesOpen()) return refusal("sync_off", "Resolving from the phone is off");
  if ((op === "delete_host" || op === "delete_local") && phoneDeleteRefused(projectId)) {
    return refusal("hpc_host", "Deleting files from the phone is not allowed on an HPC host");
  }
  return undefined;
}

/**
 * What a preview or a resolve bound itself to: the op, and for each named path
 * the row's `rowStamp` in the fresh status pass (a path with no row reads as
 * absent). The sidecar seals this into the phone's token at
 * preview and hands it back at resolve, where it is recomputed: a file whose
 * copy the act would end changed, appeared or vanished between the two changes
 * it, and the act is refused. A side taken may have moved on meanwhile, but not
 * have come or gone. Order does not matter; the hash is over the sorted rows.
 */
export function previewFingerprint(op: MobileSyncOp, paths: string[], status: Record<string, SyncEntryStatus>): string {
  const rows = [...paths].sort().map((rel) => [rel, ...rowStamp(op, status[rel])]);
  return sha256Hex(JSON.stringify([op, rows]));
}

export async function divergedPreview(projectId: string, op: MobilePreviewOp, paths: string[]) {
  const refused = blocked(projectId, op);
  if (refused) return refused;
  const status = await checkedStatus(projectId);
  if (!status) return UNREAD;
  const fingerprint = previewFingerprint(op, paths, status);
  if (op === "delete_host" || op === "delete_local") {
    // A deletion has no transfer to price: it removes the files that still
    // stand as the phone's row offered, which are all it lists.
    const standing = paths.filter((rel) => stillStands(op, status[rel]));
    return {
      status: "sync_preview" as const,
      preview: { files: standing.length, bytes: 0, overwrites: 0, destructive: standing.slice(0, 20), destructive_total: standing.length, conflicts: 0, tracked: 0, exact: true },
      fingerprint,
    };
  }
  const preview = await invoke<SyncTransferPreview>("sync_transfer_preview", {
    projectId,
    relPath: "",
    direction: op,
    // Only a diverged file overwrites the other side's changes on purpose.
    force: paths.some((rel) => status[rel]?.state === "amber"),
    relPaths: paths,
  });
  const { destructiveTotal, ...facts } = preview;
  return { status: "sync_preview" as const, preview: { ...facts, destructive_total: destructiveTotal }, fingerprint };
}

/** Take a side, delete or forget. `closed` is the bridge's reach gate, asked
 *  once more after the status pass: a switch turned off while it ran must stop
 *  the act before its first file, as it stops one that had not started. */
export async function divergedResolve<Refusal>(projectId: string, op: MobileSyncOp, paths: string[], expect: string | null | undefined, closed: () => Refusal | undefined) {
  const refused = blocked(projectId, op);
  if (refused) return refused;
  const status = await checkedStatus(projectId);
  const since = closed() ?? blocked(projectId, op);
  if (since) return since;
  if (!status) return UNREAD;
  // Everything but forgetting acts only on the rows the phone confirmed: the
  // sidecar has checked its token, and what the act ends of the rows it vouched
  // for must still be as it was.
  if (op !== "forget" && (!expect || previewFingerprint(op, paths, status) !== expect)) {
    return refusal("preview_stale", "The files changed since the preview");
  }
  // A row the pass could not look at on the host is no evidence that its copy
  // there is as confirmed: it is not touched, and counts as failed.
  const offered = paths.filter((rel) => stillStands(op, status[rel]));
  const standing = op === "forget" ? offered : offered.filter((rel) => !hostUnread(status[rel]));
  const store = useSyncStore.getState();
  const outcomes: SyncResolveOutcome[] = [];
  const failure = (error: unknown): SyncResolveOutcome => ({ failed: standing.length, firstError: String(error) });
  if (offered.length > standing.length) outcomes.push({ failed: offered.length - standing.length, firstError: "the host could not be checked" });
  if (standing.length > 0) {
    if (op === "pull") {
      outcomes.push(await store.resolveAll(projectId, standing, "host"));
    } else if (op === "push") {
      const fresh = standing.filter((rel) => status[rel]?.state === "localnew");
      const diverged = standing.filter((rel) => status[rel]?.state === "amber");
      if (diverged.length > 0) outcomes.push(await store.resolveAll(projectId, diverged, "local"));
      // A new file was never the host's: one that appeared there since is a
      // conflict for the list to show, not a file to overwrite.
      if (fresh.length > 0) outcomes.push(await store.resolveAll(projectId, fresh, "local", false));
    } else if (op === "forget") {
      outcomes.push(await store.markSelected(projectId, standing, false, false).then(() => ({ failed: 0, firstError: null }), failure));
    } else {
      outcomes.push(await store.applyDeleteAll(projectId, standing, op === "delete_host" ? "host" : "local"));
    }
  }
  const failed = outcomes.reduce((count, outcome) => count + outcome.failed, 0);
  for (const outcome of outcomes) {
    if (outcome.firstError) console.error(`mobile sync ${op}: ${outcome.firstError}`);
  }
  return {
    status: "sync_resolved" as const,
    done: offered.length - failed,
    failed,
    skipped: paths.length - offered.length,
  };
}

export async function divergedDiff(projectId: string, path: string) {
  const diff = await invoke<string>("sync_diff", { projectId, relPath: path });
  const cut = diff.length > MOBILE_DIFF_CAP;
  return { status: "sync_diff" as const, diff: cut ? diff.slice(0, MOBILE_DIFF_CAP) : diff, cut };
}

/** Tests only. */
export function resetMobileSyncProbes(): void {
  lastProbe.clear();
}
