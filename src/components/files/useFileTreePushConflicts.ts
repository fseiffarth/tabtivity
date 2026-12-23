// The file tree's push conflicts: the files a push left alone because the host's
// copy changed, asked about one at a time. An answer gives up one copy as it stood
// when asked, so that one is looked at again before it is written over. The copy
// taken instead may have moved on (a log a job is writing): it goes as it is.
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { useT } from "../../lib/i18n";
import { outcomeText, splitByStanding } from "../../lib/remote/divergedRows";
import {
  answeredWithin,
  pushFailure,
  useSyncStore,
  type SyncEntryStatus,
  type SyncFileMeta,
  type SyncResolveOutcome,
  type SyncSideMeta,
} from "../../stores/remote/sync";
import type { SyncTransferPreview } from "../../stores/remote/syncConfirm";

/** How long one look at a file's two copies may take (`readStatus` waits as long). */
const LOOK_LIMIT_MS = 120_000;

/** Whether the status compares this file's two copies. A file never synced or not
 *  selected has no row, or one that says nothing of the host's copy. */
const inStatus = (entry: SyncEntryStatus | undefined) => entry?.state === "amber" || entry?.state === "green";

const lookAt = (projectId: string, rel: string): Promise<SyncFileMeta | null> =>
  answeredWithin(useSyncStore.getState().fileMeta(projectId, rel), LOOK_LIMIT_MS).catch(() => null);

/** Whether the host positively has no such file. `sync_file_meta` cannot say: a
 *  host stat that failed reads there like a missing file. */
const goneFromHost = async (projectId: string, relPath: string): Promise<boolean> => {
  const preview = invoke<SyncTransferPreview>("sync_transfer_preview", { projectId, relPath, direction: "push", force: true, relPaths: null });
  const found = await answeredWithin(preview, LOOK_LIMIT_MS).catch(() => null);
  return found?.exact === true && found.overwrites === 0;
};

const sameCopy = (was: SyncSideMeta, is: SyncSideMeta) =>
  was.exists === is.exists && was.size === is.size && was.mtime === is.mtime;

/** `was` with the copy `op` only reads as it is now, so that `splitByStanding`
 *  holds just the one it writes over to how it stood. */
const besidesSource = (op: "push" | "pull", was: SyncEntryStatus, is: SyncEntryStatus): SyncEntryStatus => ({
  ...was,
  state: is.state,
  ...(op === "pull"
    ? { hostMtime: is.hostMtime, hostDiverged: is.hostDiverged }
    : { localMtime: is.localMtime, localDiverged: is.localDiverged }),
});

export function useFileTreePushConflicts({ t, projectId, reload, setError }: {
  t: ReturnType<typeof useT>;
  projectId: string | null;
  /** Re-list the folder on screen; it clears the error line. */
  reload: () => Promise<void>;
  setError: (message: string) => void;
}) {
  // The first path is the one asked about; answering advances the queue. `before`
  // is the status as the push that named the files left it.
  const [queue, setQueue] = useState<{ rels: string[]; before?: Record<string, SyncEntryStatus> }>({ rels: [] });
  const [pushPhase, setPushPhase] = useState<"checking" | "moving" | null>(null);
  const undone = useRef<SyncResolveOutcome[]>([]);
  const asked = useRef<Promise<SyncFileMeta | null> | null>(null);
  const { rels, before } = queue;
  const head = rels[0];

  // The tree remounts for another project: what ends after that is not its to show.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // A file the status does not compare: its copies as they are when it is asked about.
  useEffect(() => {
    asked.current = projectId && head !== undefined && !inStatus(before?.[head]) ? lookAt(projectId, head) : null;
  }, [projectId, head, before]);

  function askPushConflicts(conflicts: string[]) {
    undone.current = [];
    setQueue({ rels: conflicts, before: projectId ? useSyncStore.getState().byProject[projectId] : undefined });
  }

  async function advance(left: string[]) {
    if (!mounted.current) return;
    setPushPhase(null);
    // Another push may have asked its own questions meanwhile: those stay.
    setQueue((now) => (now.rels === rels ? { rels: left, before } : now));
    await reload();
    const text = outcomeText(t, undone.current, "fileTree.pushChangedSince");
    if (text && mounted.current) setError(text);
  }

  // Drop the whole remaining conflict queue in one click. A push over a folder or
  // a whole project can come back with hundreds of both-sides-changed files, and
  // answering "keep local or take host?" once per file is not a decision anyone
  // can make at that size — the honest answer is "not now". It is the safe
  // direction and it loses nothing: skipping touches neither side, so every file
  // left here stays diverged and stays listed in the file view's orange
  // (diverged) list, where they can be worked through one at a time with the
  // merge viewer.
  function skipAllPushConflicts() {
    if (!pushPhase) void advance([]);
  }

  /** Whether the copy `op` writes over still stands as it was asked about, or why
   *  the file is not touched. */
  async function recheck(project: string, rel: string, op: "push" | "pull"): Promise<SyncResolveOutcome | null> {
    const unchecked = { failed: 1, firstError: t("projectFilesView.hostNotChecked") };
    const moved = { failed: 0, firstError: null, moved: 1 };
    const row = before?.[rel];
    if (row && inStatus(row)) {
      const now = await useSyncStore.getState().readStatus(project);
      if (!now) return unchecked;
      const split = splitByStanding(op, [rel], { [rel]: now[rel] ? besidesSource(op, row, now[rel]) : row }, now);
      return split.standing.length > 0 ? null : split.unchecked.length > 0 ? unchecked : moved;
    }
    const was = await asked.current;
    const is = was && (await lookAt(project, rel));
    if (!was || !is) return unchecked;
    const side = op === "pull" ? "local" : "host";
    if (!sameCopy(was[side], is[side])) return moved;
    return op === "pull" || is.host.exists || (await goneFromHost(project, rel)) ? null : unchecked;
  }

  // Resolve the first queued push conflict: keep-local force-pushes, take-host
  // pulls the host copy back, skip drops it. Each advances the queue.
  async function resolvePushConflict(action: "keep" | "host" | "skip") {
    if (head === undefined || !projectId || pushPhase) return;
    if (action !== "skip") {
      setPushPhase("checking");
      try {
        const left = await recheck(projectId, head, action === "keep" ? "push" : "pull");
        if (left) undone.current.push(left);
        else {
          setPushPhase("moving");
          const { push, pull } = useSyncStore.getState();
          const failure = action === "keep" ? pushFailure(await push(projectId, head, true)) : void (await pull(projectId, head));
          if (failure) undone.current.push({ failed: 1, firstError: failure });
        }
      } catch (err) {
        undone.current.push({ failed: 1, firstError: String(err) });
      }
    }
    await advance(rels.slice(1));
  }

  return { pushConflicts: rels, pushPhase, askPushConflicts, skipAllPushConflicts, resolvePushConflict };
}
