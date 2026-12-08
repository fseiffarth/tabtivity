import { resolveProjectDirectory } from "../../types";
import { BOX_SCOPE_PREFIX, boxFolderOfScope, newTabTarget, useBoxesStore } from "../../stores/boxes";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { ROOT_SCOPE } from "../terminal/ptyId";
import { localLaunchTabSpec, vibeLocalTabSpec, type RuntimeTarget } from "./localTabSpec";
import { knownOf, listRuntimeModels, openRuntimeTunnel } from "./localRuntimes";
import { confirmRuntimeTunnel } from "./runtimeTunnelConfirm";
import { useLocalRuntimesStore } from "../../stores/localRuntimes";
import type { LocalRuntimeInfo } from "../../types";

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
 *
 * A runtime on a connected machine (`host` in the saved list) is made ready
 * first (`readyHostRuntime`): the pick is the gesture that opens its tunnel.
 * Every tab started here carries `userStarted`, the one spawn that may open a
 * runtime's tunnel (`PtyOptions.user_started`); a tab restored at launch has
 * none (`toSavedTabEntry` does not keep it).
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
  const saved = useLocalRuntimesStore.getState().runtimes.find((r) => r.id === runtime.id);
  if (saved?.host) await readyHostRuntime(saved, model);
  const cwd = opts.cwd ?? scopeStartDir(scope);
  const built =
    driver === VIBE_DRIVER_ID
      ? await vibeLocalTabSpec(scope, model, cwd, runtime)
      : await localLaunchTabSpec(scope, driver, driverLabel, model, cwd, runtime);
  const spec: Omit<TabEntry, "key"> = { ...built, userStarted: true };
  if (opts.add) {
    opts.add(spec);
    return null;
  }
  return useTabsStore.getState().addTabToScope(scope, spec);
}

/** The user said no to the first forward: nothing was opened. */
export const TUNNEL_DECLINED = "local_runtime_tunnel_declined";
/** The tunnel did not come up; the detail is the runtime's `host.state`. */
export const HOST_NOT_READY = "local_runtime_host_state";

/** The error a state other than `ok` reads as after an open. */
function hostStateError(state: string | undefined): string {
  switch (state) {
    case "host_disconnected":
      return "local_runtime_host_disconnected";
    case "tunnel_down":
      return "local_runtime_tunnel_down";
    case "needs_key":
      return "local_runtime_needs_key";
    default:
      return `${HOST_NOT_READY}: ${state ?? "unknown"}`;
  }
}

/**
 * Before a tab starts on runtime `info`, which is on a connected machine: when
 * its tunnel is not up, ask the first-forward question (once per runtime per
 * session) and open it (`open_runtime_tunnel`, which lists); when it is up,
 * list again. Either way `model` must still be listed. Rejects with a
 * `local_runtime_*` code ({@link TUNNEL_DECLINED}, {@link HOST_NOT_READY}
 * `: <state>`, `local_runtime_model_not_listed`, or the backend's own).
 */
export async function readyHostRuntime(info: LocalRuntimeInfo, model: string): Promise<void> {
  const host = info.host;
  if (!host) return;
  let listed: string[] | null;
  if (host.state !== "ok") {
    if (!(await confirmRuntimeTunnel(info.id, { host: host.label, port: host.remotePort }))) throw new Error(TUNNEL_DECLINED);
    const answer = await openRuntimeTunnel(info.id);
    useLocalRuntimesStore.getState().upsert(answer.runtime);
    const now = answer.runtime.host;
    if (now?.state !== "ok") throw new Error(answer.problem ?? hostStateError(now?.state));
    listed = now.lastListing ? now.lastListing.models.map((m) => m.id) : null;
  } else {
    const list = await listRuntimeModels(info.id);
    listed = knownOf(list.models)?.map((m) => m.id) ?? null;
  }
  if (listed && !listed.includes(model)) throw new Error("local_runtime_model_not_listed");
}
