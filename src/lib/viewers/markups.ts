/**
 * The desktop's side of the project-wide markup objects
 * (`docs/markup_objects_plan.md` §2.2, §4), the parts with no React in them:
 * the typed `markups_*` calls as the shared core's `MarkupTransport`
 * (`mobile-web/src/markup/object.ts`), the `markups-changed` event, and
 * `openMarkup` — how the Markups list, a file's marker and an agent tab's way
 * back open a file in Mark up.
 *
 * The object lives in the app's state on this machine, never in the project
 * folder; the window, the Mobile host and a server daemon share it through
 * the backend. A view names its file by the absolute path (proved by the
 * backend exactly as a Submit's is); every answer names it project-relative.
 */
import { invoke } from "@tauri-apps/api/core";
import type {
  MarkupChange,
  MarkupFile,
  MarkupId,
  MarkupObject,
  MarkupSaved,
  MarkupSummary,
  MarkupTransport,
} from "../../../mobile-web/src/markup/object";
import { basename, resolvePath } from "../paths";
import { resolveProjectDirectory } from "../../types";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore } from "../../stores/tabs";
import { internalViewerFor, type FileEntry } from "./fileUtils";
import { openFileEntry } from "../files/openFileEntry";
import { useMarkupsStore } from "../../stores/viewers/markups";

/** Rung by the backend (`{ projectId }`, no content) whenever a markup object
 *  of the project changed, was born or ended. */
export const MARKUPS_CHANGED = "markups-changed";

/** A desktop list row: `file` is the project-relative display path. */
export type DesktopMarkupSummary = MarkupSummary<string>;
/** The object as the desktop's commands answer it. */
export type DesktopMarkupObject = MarkupObject<MarkupFile>;

/** The project's open markups. */
export async function listMarkups(projectId: string): Promise<DesktopMarkupSummary[]> {
  const rows = await invoke<DesktopMarkupSummary[] | null>("markups_list", { projectId });
  return Array.isArray(rows) ? rows : [];
}

/** The object of the file at `path` (absolute), or by its handle. */
export function readMarkup(projectId: string, by: { path: string } | { id: MarkupId }): Promise<DesktopMarkupObject | null> {
  return invoke<DesktopMarkupObject | null>("markups_read", { projectId, ...by });
}

/** One page-level compare-and-swap write (§1.2). Rejects `conflict`,
 *  `markups_full`, `invalid_markup` or a resolve code. */
export function saveMarkup(projectId: string, path: string, base: number | null, change: MarkupChange): Promise<MarkupSaved> {
  return invoke<MarkupSaved>("markups_save", { projectId, path, base, change });
}

/** **Finish**: the object and every mark in it go. */
export async function finishMarkup(projectId: string, id: MarkupId): Promise<void> {
  await invoke<null>("markups_finish", { projectId, id });
}

/** A round finished (`done`) or was put back by its Undo (`undone`). */
export function setMarkupRoundState(projectId: string, id: MarkupId, round: string, state: "done" | "undone"): Promise<{ rev: number; ended: boolean }> {
  return invoke<{ rev: number; ended: boolean }>("markups_round_state", { projectId, id, round, state });
}

/** The project's markups as the shared core's transport: a view names its
 *  file by the absolute path. */
export function markupsTransport(projectId: string): MarkupTransport<string, MarkupFile, string> {
  return {
    list: () => listMarkups(projectId),
    read: (path) => readMarkup(projectId, { path }),
    save: (path, base, change) => saveMarkup(projectId, path, base, change),
    finish: (id) => finishMarkup(projectId, id),
    roundState: (id, round, state) => setMarkupRoundState(projectId, id, round, state),
  };
}

/** A markup's file as an absolute path, from its project-relative one; null
 *  when the project is not known here. */
export function markupPath(projectId: string, file: string): string | null {
  const project = useProjectsStore.getState().projects.find((entry) => entry.id === projectId);
  const dir = resolveProjectDirectory(project);
  return dir ? resolvePath(dir, file) : null;
}

/**
 * Opens the file of a markup in its viewer and Mark up on it: the viewer tab
 * of the file (an open one reused) in the project's own scope, and a pending
 * "enter Mark up" request the viewer of that file takes once it is shown
 * (`useMarkupHost`). The project is brought to the front first when another
 * one is. Returns false when the file cannot be named here.
 */
export function openMarkup(projectId: string, file: string): boolean {
  const path = markupPath(projectId, file);
  if (!path) return false;
  const projects = useProjectsStore.getState();
  const project = projects.projects.find((entry) => entry.id === projectId);
  const name = basename(file) || file;
  const dot = name.lastIndexOf(".");
  const entry: FileEntry = {
    name,
    path,
    is_dir: false,
    size: 0,
    extension: dot > 0 ? name.slice(dot).toLowerCase() : null,
    mime: null,
  };
  if (!internalViewerFor(entry)) return false;
  useMarkupsStore.getState().requestEnter(projectId, path);
  const open = () =>
    openFileEntry({
      entry,
      projectDir: resolveProjectDirectory(project),
      projectId,
      origin: "markup_list",
      external: false,
    });
  if (useTabsStore.getState().scope !== projectId && projects.activeId !== projectId) {
    void projects.setActive(projectId).then(open, () => {});
  } else open();
  return true;
}
