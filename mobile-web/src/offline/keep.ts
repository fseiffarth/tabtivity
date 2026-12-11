/**
 * What the viewer keeps of each file it opens (`docs/mobile_offline_files_plan.md`):
 * the bytes, sealed (`store.ts`), under where the file came from. A PDF's
 * bytes come from the reader's own fetch (`useSealedPdfFrame` `onBytes`);
 * anything else is read once more after it is on screen — a sent picture
 * mostly from the browser's cache.
 */
import { useEffect } from "react";
import { ApiError, getProjectDetail, sentName, viewerFileUrl, type OutboxFile, type ViewerScope } from "../api";
import { projectIdOf, projectLabelOf } from "./labels";
import { keptKind, offlineStore, pruneOffline, type OfflineMeta, type ProjectCheck } from "./store";

/** Where a file came from, stable across listings: a project file's sealed
 * `ref` is minted afresh each time, so it goes by its folder and name. */
export function offlineIdentity(scope: ViewerScope, file: Pick<OutboxFile, "name">, place?: string): string {
  if ("files" in scope) return `files/${scope.files}/${scope.on ?? "here"}/${place ?? ""}/${file.name}`;
  if ("inbox" in scope) return `inbox/${scope.inbox}/${file.name}`;
  return "tab" in scope ? `outbox/tab/${scope.tab}/${file.name}` : `outbox/project/${scope.project}/${file.name}`;
}

/** Where the online view keeps the file's marks, carried into the offline copy. */
export type KeepContext = { layerProject?: string; place?: string; folder?: string };

/** Keeps `bytes` as the file the viewer showed, filed under its project
 * (none known: not kept); never throws. */
export function keepOpened(scope: ViewerScope, file: OutboxFile, bytes: ArrayBuffer, context: KeepContext = {}): void {
  if (!keptKind(file.kind, bytes.byteLength)) return;
  const project = projectIdOf(scope, context.layerProject);
  if (!project) return;
  const meta: OfflineMeta = {
    name: file.name, shown: sentName(file), kind: file.kind, size: file.size, modified: file.modified,
    project: projectLabelOf(scope, context.layerProject), scope,
    ...(context.layerProject ? { layerProject: context.layerProject } : {}),
    ...(context.place !== undefined ? { place: context.place } : {}),
    ...(context.folder !== undefined ? { folder: context.folder } : {}),
    ...(file.original ? { original: file.original } : {}),
  };
  void offlineStore().keep(offlineIdentity(scope, file, context.place), meta, bytes, { project, files: "files" in scope }).catch(() => {});
}

/** Reads the file shown and keeps it, once it is on screen (`ready`). Off for
 * a PDF (its reader hands the bytes over) and for an offline copy. */
export function useKeepOpened(scope: ViewerScope, file: OutboxFile, ready: boolean, context: KeepContext): void {
  const { layerProject, place, folder } = context;
  useEffect(() => {
    if (!ready || !keptKind(file.kind, file.size)) return;
    const controller = new AbortController();
    void offlineStore().ready().then(async (keeping) => {
      if (!keeping || controller.signal.aborted || !projectIdOf(scope, layerProject)) return;
      // A picture is in the browser's cache already (its `<img>`); anything
      // else is read past it, so the kept copy is the only one at rest
      // besides what the viewer's own load left (gap 70).
      const response = await fetch(viewerFileUrl(scope, file), { signal: controller.signal, ...(file.kind.startsWith("image/") ? {} : { cache: "no-store" as const }) });
      if (!response.ok) return;
      const bytes = await response.arrayBuffer();
      if (!controller.signal.aborted) keepOpened(scope, file, bytes, { layerProject, place, folder });
    }).catch(() => {});
    return () => controller.abort();
    // The file's fields, not its object: a listing poll hands a new one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, file.name, file.ref, file.kind, file.size, file.modified, layerProject, place, folder]);
}

/** What the host says of a kept file's project: `gone` when it no longer
 * lists it to this phone, `files_off` when its "Project files on the phone"
 * switch is off, `unknown` when it did not answer. */
export async function checkKeptProject(project: string): Promise<ProjectCheck> {
  try {
    const detail = await getProjectDetail(project);
    return detail.files_off ? "files_off" : "listed";
  } catch (reason) {
    return reason instanceof ApiError && reason.code === "project_not_found" ? "gone" : "unknown";
  }
}

/** At an online visit: kept files of a project the host stopped listing, or
 * from project files switched off, go (`pruneOffline`); never throws. */
export function pruneOfflineOnline(): void {
  void pruneOffline(offlineStore(), checkKeptProject).catch(() => {});
}
