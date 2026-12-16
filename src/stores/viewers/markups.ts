/**
 * The project-wide markup objects as the desktop's surfaces list them
 * (`docs/markup_objects_plan.md` §4): the summaries per project
 * (`markups_list`), loaded when a surface first shows a project and again on
 * `markups-changed` — while some surface of that project is on screen; one
 * that hides catches up when it shows again. The Files tree's markers, the
 * Mark up button's dot, the cockpit's Markups group and an agent tab's way
 * back read it. The views of a file do not: they sync their object
 * themselves (`mobile-web/src/markup/sync.ts`).
 *
 * Also the pending "enter Mark up" request (`requestEnter`): set by
 * `openMarkup` before the file's viewer opens, taken by that viewer once it
 * is shown (`useMarkupHost`).
 */
import { useEffect } from "react";
import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { subscribeTauri } from "../../hooks/useTauriListener";
import { listMarkups, MARKUPS_CHANGED, type DesktopMarkupSummary } from "../../lib/viewers/markups";
import { needsYou } from "../../../mobile-web/src/markup/object";

/** A request to open a file in Mark up, waiting for its viewer. */
export type MarkupEnterRequest = { projectId: string; path: string; at: number };

/** How long an enter request waits for its viewer to show. */
const ENTER_WAIT_MS = 30_000;

interface MarkupsState {
  /** Each loaded project's open markups. */
  byProject: Record<string, DesktopMarkupSummary[]>;
  /** Projects whose list moved on since it was last read (`markups-changed`). */
  stale: Record<string, true>;
  enter: MarkupEnterRequest | null;
  load: (projectId: string) => Promise<void>;
  /** Marks a project's list as moved on (the event's handler). */
  touch: (projectId: string) => void;
  /** Drops one markup from the list at once (it was finished here). */
  drop: (projectId: string, id: string) => void;
  requestEnter: (projectId: string, path: string) => void;
  /** Takes the enter request when it is for this file and still fresh. */
  takeEnter: (projectId: string, path: string) => boolean;
}

/** The newest read per project: an older answer arriving late is dropped. */
const loads = new Map<string, number>();

export const useMarkupsStore = create<MarkupsState>((set, get) => ({
  byProject: {},
  stale: {},
  enter: null,
  load: async (projectId) => {
    const ask = (loads.get(projectId) ?? 0) + 1;
    loads.set(projectId, ask);
    set((s) => {
      if (!s.stale[projectId]) return {};
      const stale = { ...s.stale };
      delete stale[projectId];
      return { stale };
    });
    let rows: DesktopMarkupSummary[];
    try {
      rows = await listMarkups(projectId);
    } catch {
      // A backend without the command, or a project it refuses: no markups.
      rows = [];
    }
    if (loads.get(projectId) !== ask) return;
    set((s) => ({ byProject: { ...s.byProject, [projectId]: rows } }));
  },
  touch: (projectId) => set((s) => (s.stale[projectId] ? {} : { stale: { ...s.stale, [projectId]: true } })),
  drop: (projectId, id) =>
    set((s) => {
      const rows = s.byProject[projectId];
      if (!rows?.some((row) => row.id === id)) return {};
      return { byProject: { ...s.byProject, [projectId]: rows.filter((row) => row.id !== id) } };
    }),
  requestEnter: (projectId, path) => set({ enter: { projectId, path, at: Date.now() } }),
  takeEnter: (projectId, path) => {
    const request = get().enter;
    if (!request || request.projectId !== projectId || request.path !== path) return false;
    set({ enter: null });
    return Date.now() - request.at <= ENTER_WAIT_MS;
  },
}));

// One subscription to `markups-changed` for the window, held while any
// surface listens (`useProjectMarkups`).
let listeners = 0;
let stop: (() => void) | null = null;

function retain(): () => void {
  listeners += 1;
  if (listeners === 1) {
    stop = subscribeTauri(() =>
      listen<{ projectId?: string }>(MARKUPS_CHANGED, (event) => {
        const projectId = event.payload?.projectId;
        const store = useMarkupsStore.getState();
        if (typeof projectId === "string") store.touch(projectId);
        else for (const id of Object.keys(store.byProject)) store.touch(id);
      }),
    );
  }
  return () => {
    listeners -= 1;
    if (listeners === 0) {
      stop?.();
      stop = null;
    }
  };
}

/** No rows: one shared array, so a project without markups re-renders nothing. */
const NONE: readonly DesktopMarkupSummary[] = [];

/**
 * The open markups of each of `projectIds`, kept current while `visible`:
 * read on first show and after each `markups-changed` of that project; a
 * change heard while hidden is read when shown again.
 */
export function useProjectsMarkups(projectIds: readonly string[], visible = true): Record<string, readonly DesktopMarkupSummary[]> {
  const key = projectIds.join("\n");
  useEffect(() => retain(), []);
  const stale = useMarkupsStore((s) => projectIds.filter((id) => s.stale[id] || !(id in s.byProject)).join("\n"));
  useEffect(() => {
    if (!visible || !stale) return;
    for (const id of stale.split("\n")) void useMarkupsStore.getState().load(id);
    // `key` keeps the effect honest when the projects change.
  }, [visible, stale, key]);
  const byProject = useMarkupsStore((s) => s.byProject);
  const out: Record<string, readonly DesktopMarkupSummary[]> = {};
  for (const id of projectIds) out[id] = byProject[id] ?? NONE;
  return out;
}

/** `useProjectsMarkups` for one project (none: no rows). */
export function useProjectMarkups(projectId: string | null, visible = true): readonly DesktopMarkupSummary[] {
  const ids = projectId ? [projectId] : [];
  return useProjectsMarkups(ids, visible)[projectId ?? ""] ?? NONE;
}

/** Path separators as the list writes them. */
function slashed(path: string): string {
  return path.replace(/\\/g, "/");
}

/** The open markup of the file `rel` (project-relative), if any. */
export function markupForFile(rows: readonly DesktopMarkupSummary[], rel: string): DesktopMarkupSummary | undefined {
  const want = slashed(rel);
  return rows.find((row) => slashed(row.file) === want);
}

/** The file marker's state per project-relative path: `needs` when the
 *  markup waits on the reader (`needsYou`), `open` otherwise. */
export function markupMarks(rows: readonly DesktopMarkupSummary[]): Record<string, "open" | "needs"> {
  const out: Record<string, "open" | "needs"> = {};
  for (const row of rows) if (!row.missing) out[slashed(row.file)] = needsYou(row) ? "needs" : "open";
  return out;
}

/**
 * The markups an agent tab works on, for its prompt strip's way back: those
 * whose newest round went to the tab (its `scheduleTargetId`) and is still
 * out, or that wait on the reader (a question, ticks) since that round.
 */
export function markupsForTab(rows: readonly DesktopMarkupSummary[], scheduleTargetId: string | null | undefined): DesktopMarkupSummary[] {
  if (!scheduleTargetId) return [];
  return rows.filter((row) => {
    const newest = row.rounds.reduce<DesktopMarkupSummary["rounds"][number] | null>((best, round) => (!best || Date.parse(round.at) >= Date.parse(best.at) ? round : best), null);
    return newest?.target === scheduleTargetId && (newest.state === "out" || needsYou(row));
  });
}
