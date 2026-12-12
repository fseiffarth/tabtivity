/**
 * Project names for the offline list, by the phone's opaque project and tab
 * ids, as the last project screens read them (`getProjectDetail`). In memory
 * only: the name goes into a kept file's sealed record (`store.ts`), never
 * anywhere in the clear. The project a tab belongs to (its opaque id) is what
 * a kept file is filed under in the clear, so the host's catalog can take it
 * away again (`pruneOffline`).
 */
import type { ViewerScope } from "../api";

const byProject = new Map<string, string>();
const byTab = new Map<string, string>();
const projectOfTab = new Map<string, string>();

export function noteProjectLabels(project: { id: string; label: string }, tabs: readonly { id: string }[]): void {
  byProject.set(project.id, project.label);
  for (const tab of tabs) {
    byTab.set(tab.id, project.label);
    projectOfTab.set(tab.id, project.id);
  }
}

/** The opaque id of the project a file opened through `scope` belongs to:
 * the markup layer's project when it names one (a tab's own layer is
 * `tab:…`), else the scope's, else the project the tab was last listed
 * under. `undefined` when the phone does not know it. */
export function projectIdOf(scope: ViewerScope, layerProject?: string): string | undefined {
  if (layerProject && !layerProject.startsWith("tab:")) return layerProject;
  if ("files" in scope) return scope.files;
  if ("project" in scope) return scope.project;
  if ("tab" in scope) return projectOfTab.get(scope.tab);
  return projectOfTab.get(scope.inbox);
}

/** The project name a file opened through `scope` belongs to, when known. */
export function projectLabelOf(scope: ViewerScope, layerProject?: string): string | undefined {
  if (layerProject && byProject.has(layerProject)) return byProject.get(layerProject);
  if ("files" in scope) return byProject.get(scope.files);
  if ("project" in scope) return byProject.get(scope.project);
  if ("tab" in scope) return byTab.get(scope.tab);
  return byTab.get(scope.inbox);
}
