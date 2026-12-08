import { resolveProjectDirectory } from "../../types";
import { BOX_SCOPE_PREFIX, boxFolderOfScope, newTabTarget, useBoxesStore } from "../../stores/boxes";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { ROOT_SCOPE } from "../terminal/ptyId";
import { localLaunchTabSpec, vibeLocalTabSpec, type RuntimeTarget } from "./localTabSpec";

/**
 * "Open with …" on a model row of a runtime other than Ollama
 * (`components/models/RuntimeOpenWith`): the tab, built by the one local-model
 * builder (`lib/agents/localTabSpec`) and added to the window's current scope —
 * a project, the root console or a box — the way the + menu's Ollama rows are.
 */

/** The `list_local_drivers` id of Mistral on a runtime: the one row with no launch line. */
export const VIBE_DRIVER_ID = "vibe";

/**
 * The folder a new tab of `scope` starts in, as the + menu has it: the project's
 * folder, the root console's, or a box's member (the active tab's) else the
 * box's own folder. Empty when the scope has none (the backend then picks).
 */
export function scopeStartDir(scope: string): string {
  const projects = useProjectsStore.getState();
  if (scope === ROOT_SCOPE) return projects.rootDir ?? "";
  if (scope.startsWith(BOX_SCOPE_PREFIX)) {
    const boxes = useBoxesStore.getState().boxes;
    const tabs = useTabsStore.getState();
    const activeCwd = tabs.tabs.find((tab) => tab.key === tabs.activeKey)?.cwd;
    return newTabTarget(scope, activeCwd, boxes, projects.projects)?.cwd || boxFolderOfScope(scope, boxes);
  }
  return resolveProjectDirectory(projects.projects.find((project) => project.id === scope));
}

/**
 * Open `model` of `runtime` in a new tab of `scope`, driven by `driver` (a
 * `list_local_drivers` id; `vibe` is Mistral). Loads the model first when it is
 * known not to be in memory and the runtime can (`RuntimeTarget`), and starts
 * nothing else: no runtime, no Ollama. Rejects with the backend's refusal (a
 * `local_runtime_*` code) and adds no tab then.
 *
 * A + menu passes its own `cwd` (the subwindow's launch folder) and `add` (the
 * main bar adds into its subwindow, a popout streams the tab to the main
 * window); the tab is then theirs to add and the promise resolves with null.
 */
export async function openModelOnRuntime(opts: {
  scope: string;
  runtime: RuntimeTarget;
  driver: string;
  driverLabel: string;
  model: string;
  cwd?: string;
  add?: (spec: Omit<TabEntry, "key">) => void;
}): Promise<TabEntry | null> {
  const { scope, runtime, driver, driverLabel, model } = opts;
  const cwd = opts.cwd ?? scopeStartDir(scope);
  const spec =
    driver === VIBE_DRIVER_ID
      ? await vibeLocalTabSpec(scope, model, cwd, runtime)
      : await localLaunchTabSpec(scope, driver, driverLabel, model, cwd, runtime);
  if (opts.add) {
    opts.add(spec);
    return null;
  }
  return useTabsStore.getState().addTabToScope(scope, spec);
}
