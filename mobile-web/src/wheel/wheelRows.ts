/**
 * What the project wheel lists: which projects, in what order, and what each
 * one's agents are doing. The two reads are Home's own (`/projects?view=active`
 * and `/activity`), kept for the page's life so the wheel opens with the last
 * answer under the fingers and refreshes while it is up.
 */
import { api, getActivity, type ActivityTab, type ProjectRow } from "../api";
import { readOrder } from "../prefs";
import { isHidden, readProjectSorting, type ProjectSorting } from "../projectGroups";
import { arrangeProjects, sortProjectsByAgents } from "../projectOrder";
import { firstGrapheme } from "../components/TabCard";
import { rememberScopeKind } from "../scopeKind";
import type { RecentProject } from "./recentProjects";
import { keepWheelData, type WheelData } from "./wheelCache";

/** The ring's places. More would put two under one fingertip on a phone. */
export const WHEEL_PLACES = 8;

export type WheelState = "question" | "interrupted" | "working" | "done" | "idle";

/** Reads both lists. The activity is extra: without it the rows still stand. */
export async function loadWheelData(signal?: AbortSignal): Promise<WheelData> {
  const [list, activity] = await Promise.all([
    api<{ projects: ProjectRow[] }>("/api/v1/projects?view=active", { signal }),
    getActivity(signal).then((answer) => answer.tabs, () => [] as ActivityTab[]),
  ]);
  for (const project of list.projects) rememberScopeKind(project.id, project.kind);
  return keepWheelData({ rows: list.projects, tabs: activity, at: Date.now() });
}

/**
 * Pure: the ring, clockwise from the top. Where the reader is comes first, then
 * the projects last visited on this phone, so one step always reaches the
 * project before this one; the rest follow in Home's order, without the ones
 * hidden there. Tabby is no project: it is on the ring only when the reader
 * is in it.
 */
export function wheelOrder(
  data: Pick<WheelData, "rows" | "tabs">,
  current: string,
  recent: readonly RecentProject[],
  arranged: readonly string[] = readOrder("projectOrder"),
  sorting: ProjectSorting = readProjectSorting(),
): string[] {
  const rows = data.rows.filter((row) => row.kind !== "assistant");
  const listed = new Set(rows.map((row) => row.id));
  const rest = arrangeProjects(
    sortProjectsByAgents(rows.filter((row) => row.kind !== "root"), data.tabs), (row) => row.id, arranged,
  ).filter((row) => !isHidden(sorting, row.id));
  const ids = [current, ...recent.map((entry) => entry.id).filter((id) => listed.has(id)), ...rest.map((row) => row.id)];
  return [...new Set(ids)].slice(0, WHEEL_PLACES);
}

/** Pure: the most pressing thing a project's agents are at. */
export function wheelState(row: ProjectRow | undefined, tabs: readonly ActivityTab[]): WheelState {
  const states = new Set(tabs.filter((tab) => tab.project_id === row?.id).map((tab) => tab.agent_status));
  for (const state of ["question", "interrupted", "working", "done"] as const) {
    if (states.has(state) || (state !== "interrupted" && (row?.agents?.[state] ?? 0) > 0)) return state;
  }
  return "idle";
}

/** Pure: the two letters a project wears on the ring. */
export function wheelInitials(row: ProjectRow | undefined): string {
  if (!row) return "•";
  if (row.kind === "box") return "⬡";
  if (row.kind === "root") return ">_";
  const words = row.label.split(/[\s\-_./]+/).filter(Boolean);
  if (words.length > 1) return `${firstGrapheme(words[0])}${firstGrapheme(words[1])}`.toUpperCase();
  const first = firstGrapheme(row.label);
  const second = firstGrapheme(row.label.trim().slice(first.length));
  return second === "?" ? first.toUpperCase() : first.toUpperCase() + second.toLowerCase();
}
