import type { TranslationKey } from "../i18n";
import { fmtModified } from "../viewers/fileUtils";
import type { HostNewFile, HostNewScan, SyncEntryStatus, SyncResolveOutcome } from "../../stores/remote/sync";
import type { SyncTransferPreview } from "../../stores/remote/syncConfirm";
import { newerFileSide } from "../viewers/syncSideTimes";

/**
 * What a diverged file's row says and offers, from its status alone: the
 * desktop's orange view and the phone's Diverged list read the same rules. No
 * store and no Tauri here, so the phone bundle can import it.
 */

export interface MtimeCue {
  text: string;
  tone: "remote" | "local" | "neutral";
  title: string;
}

/** Which side moved, as a small badge. The verdict comes from the backend's
 *  `host_diverged`/`local_diverged` — each side compared to its own recorded
 *  base, so host/local clock skew can never pick the wrong authority. The
 *  mtimes are kept purely as DISPLAY metadata (the tooltip's "modified when"
 *  lines); the badge's tone/text no longer trusts them. Tone always names the
 *  side the text is about: remote = --warning (orange), local = --success
 *  (green), matching the take-remote/keep-local icon buttons below.
 *
 *  A row only reaches this list once the manifest has recorded a synced base
 *  for it (`amberPaths` reads `state === "amber"`, which `compute_state`
 *  never sets for an untracked path) — so a null mtime here is never "this
 *  file was never synced," it's "this file WAS synced and one side's copy
 *  has since been deleted." The tooltip says so explicitly, since the badge
 *  text alone ("Remote only") reads ambiguously otherwise. Exported for tests. */
export function mtimeDivergenceCue(
  t: (key: TranslationKey, params?: Record<string, string | number>) => string,
  hostMtime: number | null | undefined,
  localMtime: number | null | undefined,
  hostDiverged: boolean,
  localDiverged: boolean,
  hostChecked: boolean,
): MtimeCue {
  const hostLabel =
    hostMtime != null
      ? t("projectFilesView.remoteModified", { when: fmtModified(hostMtime) })
      : t("projectFilesView.remoteDeletedSinceSync");
  const localLabel =
    localMtime != null
      ? t("projectFilesView.localModified", { when: fmtModified(localMtime) })
      : t("projectFilesView.localDeletedSinceSync");
  const title = `${hostLabel}\n${localLabel}`;
  if (hostMtime == null && localMtime == null) {
    // "Gone on both sides" is a host fact — only claim it when this pass
    // actually asked the host. A cold pool (or an errored stat) reports every
    // host mtime as null, and asserting a deletion out of that would put the
    // Forget action under a false sentence.
    if (!hostChecked) {
      const uncheckedLabel = t("projectFilesView.localGoneHostUnchecked");
      return { text: uncheckedLabel, tone: "neutral", title: `${uncheckedLabel}\n${localLabel}` };
    }
    return { text: t("projectFilesView.goneBothSides"), tone: "neutral", title };
  }
  if (hostMtime == null) return { text: t("projectFilesView.localOnly"), tone: "local", title };
  if (localMtime == null) return { text: t("projectFilesView.remoteOnly"), tone: "remote", title };
  // Both present: use the backend's per-side base comparison, never a
  // cross-machine mtime comparison.
  if (hostDiverged && localDiverged)
    return { text: t("projectFilesView.bothChanged"), tone: "neutral", title };
  if (hostDiverged) return { text: t("projectFilesView.remoteNewer"), tone: "remote", title };
  if (localDiverged) return { text: t("projectFilesView.localNewer"), tone: "local", title };
  // Neither flagged (a self-heal race): nothing actually diverged.
  return { text: t("projectFilesView.sameTime"), tone: "neutral", title };
}

/**
 * Splits diverged files by which side holds the newer copy, for the orange
 * view's "take the newer one for all". The backend's per-side direction wins
 * (only the host moved from its recorded base → host; only the mirror → local),
 * so clock skew cannot flip it; a file both sides changed falls back to the
 * mtime comparison. A file with a side missing (a deletion), one with equal
 * mtimes, and one not in the map are left out — nothing says which copy is newer.
 */
export function splitByNewerSide(
  byPath: Record<string, SyncEntryStatus> | undefined,
  relPaths: string[],
): { host: string[]; local: string[] } {
  const host: string[] = [];
  const local: string[] = [];
  for (const rel of relPaths) {
    const e = byPath?.[rel];
    const newer = e ? newerFileSide(e) : null;
    if (newer) (newer.side === "host" ? host : local).push(rel);
  }
  return { host, local };
}

/**
 * Diverged files minus the ones BOTH sides changed since their recorded base
 * (the backend's per-side flags, both copies present) — the orange view's
 * "exclude changed on both" tick, so a bulk take-a-side never silently drops
 * one side's edits of a true conflict; those are resolved per row.
 */
export function withoutChangedOnBoth(
  byPath: Record<string, SyncEntryStatus> | undefined,
  relPaths: string[],
): string[] {
  return relPaths.filter((rel) => {
    const e = byPath?.[rel];
    return !(e && e.hostMtime != null && e.localMtime != null && e.hostDiverged && e.localDiverged);
  });
}

/**
 * Which side a 🗑 in the orange view would delete: the surviving copy of a file
 * deleted on exactly one side, or null when no deletion applies. Deleting the
 * mirror copy is only offered when the host was actually consulted and
 * positively reported the file gone (`hostChecked`) — a cold pool reports every
 * host mtime as null without asking. The backend re-verifies either premise
 * against live state before deleting anything.
 */
export function deleteSideOf(e: SyncEntryStatus | undefined): "host" | "local" | null {
  if (!e) return null;
  const noHostFile = e.hostMtime == null;
  const noLocalFile = e.localMtime == null;
  if (noLocalFile && !noHostFile) return "host";
  if (noHostFile && !noLocalFile && e.hostChecked) return "local";
  return null;
}

/** Splits diverged files by the side a 🗑 would delete (`deleteSideOf`), for the
 *  orange view's "delete for all"; files no deletion applies to are left out. */
export function splitByDeleteSide(
  byPath: Record<string, SyncEntryStatus> | undefined,
  relPaths: string[],
): { host: string[]; local: string[] } {
  const host: string[] = [];
  const local: string[] = [];
  for (const rel of relPaths) {
    const side = deleteSideOf(byPath?.[rel]);
    if (side) (side === "host" ? host : local).push(rel);
  }
  return { host, local };
}

/**
 * The diverged files BOTH sides changed since their recorded base (the backend's
 * per-side flags, both copies present) — the true conflicts, the complement of
 * `withoutChangedOnBoth`. What "Hand to an agent" takes from the orange list.
 */
export function bothChangedPaths(
  byPath: Record<string, SyncEntryStatus> | undefined,
  relPaths: string[],
): string[] {
  return relPaths.filter((rel) => {
    const e = byPath?.[rel];
    return !!(e && e.hostMtime != null && e.localMtime != null && e.hostDiverged && e.localDiverged);
  });
}

/** What can be done to one row: take the host's copy, take the mirror's,
 *  finish a deletion on the side named, or stop tracking it. */
export type DivergedOp = "pull" | "push" | "delete_host" | "delete_local" | "forget";

/** Whether `op` still does what the row offered. A list can be minutes old by
 *  the time its confirmation is answered, and the row's side may have changed
 *  since: a file both sides hold again must not lose its copy to a deletion
 *  asked about before. */
export function stillStands(op: DivergedOp, entry: SyncEntryStatus | undefined): boolean {
  if (!entry) return false;
  if (op === "push" && entry.state === "localnew") return true;
  if (entry.state !== "amber") return false;
  switch (op) {
    case "pull": return entry.hostMtime != null;
    case "push": return entry.localMtime != null;
    case "delete_host": return deleteSideOf(entry) === "host";
    case "delete_local": return deleteSideOf(entry) === "local";
    case "forget": return entry.hostMtime == null && entry.localMtime == null;
  }
}

/** What of a row a confirmation of `op` binds itself to. Taking a side ends one
 *  copy, the one written over, so only that side is held: the copy taken may have
 *  moved on (a log a job is writing) and goes as it is by then. Whether there was
 *  one to take is held too: a confirmation without it named no file it replaces.
 *  Everything else rests on both sides. A side is its modification time and whether it left its
 *  recorded base (a copy that kept its time but not its size shows only there).
 *  Two equal stamps are the same row to `op`. */
export function rowStamp(op: DivergedOp, entry: SyncEntryStatus | undefined): (string | number | boolean | null)[] {
  if (op === "pull") return entry ? [entry.localMtime, entry.localDiverged, entry.hostMtime != null] : [null, null, null];
  if (op === "push") return entry ? [entry.hostMtime, entry.hostDiverged, entry.localMtime != null] : [null, null, null];
  if (!entry) return [null, null, null, null, null];
  return [entry.state, entry.hostMtime, entry.localMtime, entry.hostDiverged, entry.localDiverged];
}

/** Whether the status read behind this row could not look at the host's copy, so
 *  the row is no evidence about it. A new local file's row never asks. */
export function hostUnread(entry: SyncEntryStatus | undefined): boolean {
  return !!entry && entry.state !== "localnew" && !entry.hostChecked;
}

/**
 * The confirmed files, sorted by what a status read after the yes says of them:
 * `standing` are still the rows the confirmation was asked over (`before`), as
 * far as `op` ends anything (`rowStamp`), `moved` changed there since or no longer
 * fit `op`, and `unchecked` are ones whose host copy that read could not look at,
 * which is no evidence of either. Only `standing` may be acted on. A row `op`
 * never fitted (taking a host copy that is gone) stands as long as it is
 * unchanged: the backend says why it does not go.
 */
export function splitByStanding(
  op: DivergedOp,
  relPaths: string[],
  before: Record<string, SyncEntryStatus> | undefined,
  now: Record<string, SyncEntryStatus>,
): { standing: string[]; moved: string[]; unchecked: string[] } {
  const split = { standing: [] as string[], moved: [] as string[], unchecked: [] as string[] };
  for (const rel of relPaths) {
    const was = before?.[rel];
    const is = now[rel];
    const stamp = rowStamp(op, is);
    if (hostUnread(is)) split.unchecked.push(rel);
    else if (rowStamp(op, was).every((v, i) => v === stamp[i]) && (stillStands(op, is) || !stillStands(op, was)))
      split.standing.push(rel);
    else split.moved.push(rel);
  }
  return split;
}

/**
 * `splitByStanding` for files only the host holds, which have no status row: what
 * a host scan after the yes says of the files as the list had them (`shown`). It
 * must find each again; one it does not list is gone, in the mirror or tracked by
 * now, unless the scan stopped short of the whole tree. A deletion ends the host's
 * copy, so that must also have kept its size and time. A download writes over
 * nothing while the scan still lists the file, so it takes a grown log as it is.
 */
export function splitHostOnlyByStanding(
  op: "pull" | "delete_host",
  shown: HostNewFile[],
  now: HostNewScan,
): { standing: string[]; moved: string[]; unchecked: string[] } {
  const split = { standing: [] as string[], moved: [] as string[], unchecked: [] as string[] };
  const found = new Map(now.files.map((f) => [f.relPath, f]));
  for (const was of shown) {
    const is = found.get(was.relPath);
    if (is && (op === "pull" || (is.size === was.size && is.mtime === was.mtime))) split.standing.push(was.relPath);
    else if (!is && now.truncated) split.unchecked.push(was.relPath);
    else split.moved.push(was.relPath);
  }
  return split;
}

/** What a confirmed act left undone, in one line; null when nothing was. `movedKey`
 *  says of the files that moved since when, where no list was read. */
export function outcomeText(
  t: (key: TranslationKey, params?: Record<string, string | number>) => string,
  outcomes: SyncResolveOutcome[],
  movedKey: TranslationKey = "projectFilesView.changedSinceRead",
): string | null {
  // A file the host's own copy blocked is a skip, not a failure: named as the
  // single-row upload names it.
  const blocked = outcomes.reduce((n, o) => n + (o.blocked ?? 0), 0);
  const failed = outcomes.reduce((n, o) => n + o.failed, 0) - blocked;
  const moved = outcomes.reduce((n, o) => n + (o.moved ?? 0), 0);
  const parts: string[] = [];
  if (failed > 0) {
    const error = outcomes.find((o) => o.firstError)?.firstError ?? "";
    parts.push(t("projectFilesView.resolveFailed", { count: failed, error }));
  }
  if (blocked > 0) parts.push(t("projectFilesPane.syncSkipped", { count: blocked }));
  if (moved > 0) parts.push(t(movedKey, { count: moved }));
  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * How many receiving-side files a transfer replaces, as far as its preview tells:
 * a blocked file is left alone, so it is not one of them. `sure` is what the
 * counts prove. A blocked file whose host copy was deleted is no overwrite, so up
 * to `most` can be meant, unless the files are new (`newFiles`).
 */
export function replacedFiles(preview: Pick<SyncTransferPreview, "files" | "overwrites" | "conflicts">, newFiles = false): { sure: number; most: number } {
  const sure = Math.max(0, preview.overwrites - preview.conflicts);
  return { sure, most: newFiles ? sure : Math.min(preview.overwrites, preview.files - preview.conflicts) };
}
