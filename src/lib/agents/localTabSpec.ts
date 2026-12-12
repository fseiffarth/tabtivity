import { invoke } from "@tauri-apps/api/core";
import { useProjectsStore } from "../../stores/projects";
import { boxScopeId, useBoxesStore } from "../../stores/boxes";
import type { HostModel, HostModelDriver, TabEntry } from "../../stores/tabs";
import { AGENT_ITEMS, buildStaticTabSpec } from "../tabs/newTabItems";
import { registerHostBoundTab } from "../remote/hostBound";
import { MOBILE_ACCESS_KEY, envName } from "../brand";
import { localDriverKeyed, localSessionTail, runtimeSessionTail } from "../../stores/tabs/tabKinds";
import type { RuntimeAnswer } from "../../types";
import { loadRuntimeModel } from "./localRuntimes";

/**
 * The tab a local (Ollama) model opens — ONE builder for the main window's
 * `TabBar`, the popout's `NewTabMenu` and the phone's ＋ (`MobileBridgeHost`),
 * which must agree on what such a tab carries or the phone could start one
 * the desktop would not restore.
 *
 * Both start Ollama when it is down; neither waits for the model to load.
 *
 * A model on a saved runtime other than Ollama (`runtime`, the "Open with …"
 * fly-out of its row) is the same tab with three differences: nothing starts
 * Ollama (and nothing ever starts a runtime), the `prepare_*` commands take the
 * runtime's id and answer its direct launch line, and the tab carries the id
 * (`TabEntry.localRuntime`, sent with the spawn). A model that is not in memory
 * is loaded first when the runtime can (`loadBeforeLaunch`), the way an Ollama
 * model is loaded when the + menu launches it.
 */

/** The runtime other than Ollama a tab is built for. */
export interface RuntimeTarget {
  /** A `list_local_runtimes` id. */
  id: string;
  /** The runtime's name, shown after the model in the tab's label. */
  label?: string;
  /** Whether the model is in memory now (`false` means a load first); null or absent when the runtime cannot say. */
  resident?: boolean | null;
  /** The runtime's own answer to "can a model be loaded from here"; only a known one makes the open load. */
  load?: RuntimeAnswer<null> | null;
}

/** Load the model on the runtime and wait, when it is known not to be in
 *  memory and the runtime can. A runtime that cannot, or a load that fails,
 *  does not stop the open: the tab then reports whatever the runtime answers
 *  (a router loads on its first request). Never starts the runtime itself. */
async function loadBeforeLaunch(runtime: RuntimeTarget, model: string): Promise<void> {
  if (runtime.resident !== false || runtime.load?.state !== "known") return;
  try {
    await loadRuntimeModel(runtime.id, model);
  } catch {
    // Open anyway.
  }
}

/** Whether `scope`'s tabs are the phone's: a project or box with its Mobile
 * switch on. The root console never is here — its agent tabs are not
 * tmux-wrapped (`shouldPersistLocalTab`), so the phone could not attach. */
function mobileScope(scope: string): boolean {
  const project = useProjectsStore.getState().projects.find((entry) => entry.id === scope);
  if (project) return !!project[MOBILE_ACCESS_KEY];
  return !!useBoxesStore.getState().boxes.find((box) => boxScopeId(box.id) === scope)?.[MOBILE_ACCESS_KEY];
}

/** Mistral (`vibe`) on `model`, in its own per-model `VIBE_HOME`. Resumable by
 * its session id, so it restores anywhere without a launch line. On a runtime
 * other than Ollama the home is the runtime's (`<runtime id>.<model>`) and the
 * tab says so in `localRuntime`, which is also all that tells a restore where
 * it ran, since vibe has no launch line to carry it. */
export async function vibeLocalTabSpec(
  scope: string,
  model: string,
  cwd: string,
  runtime?: RuntimeTarget,
): Promise<Omit<TabEntry, "key">> {
  if (!runtime) await invoke("ensure_ollama_running");
  const { vibe_home, alias } = await invoke<{ vibe_home: string; alias: string }>(
    "prepare_local_agent",
    runtime ? { model, runtimeId: runtime.id } : { model },
  );
  if (runtime) await loadBeforeLaunch(runtime, model);
  const sessionId = crypto.randomUUID();
  return {
    label: runtime?.label ? `${model} · ${runtime.label}` : model,
    cmd: "vibe",
    args: [],
    // TABTIVITY_LOCAL_MODEL records WHICH model this tab is driving, so the usage
    // recap can break local agent tabs down by model — and ONLY that (#150): the
    // right to run outside the project's container is granted by `hostBoundUid`
    // below, registered as a file in the state dir, so a display-only change here
    // can no longer hand out a container escape. `VIBE_ACTIVE_MODEL` carries the
    // resolved alias, not necessarily the name the user picked. On a runtime the
    // backend reads the model from it and replaces `VIBE_HOME` with its own.
    env: { VIBE_HOME: vibe_home, VIBE_ACTIVE_MODEL: alias, [envName("LOCAL_MODEL")]: model, [envName("TAB_UID")]: sessionId },
    cwd,
    kind: "local_agent",
    sessionId,
    hostBoundUid: await registerHostBoundTab(scope),
    ...(runtime ? { localRuntime: runtime.id } : {}),
  };
}

/**
 * `model` driven through another coding agent (`LOCAL_DRIVERS`: OpenCode, Pi,
 * Claude Code, Codex, Droid, OpenClaw, Cline). The backend resolves the spawn line — `ollama launch
 * <agent> --model <model>` when available, else a direct fallback — so the tab
 * carries everything in cmd+args (no env to re-hydrate).
 *
 * In a Mobile-access scope the tab also records that line (`localLaunch`), which
 * makes it restorable and so reachable from the phone; elsewhere it stays the
 * session-only tab it always was. OpenCode resumes, so it keeps a key and the
 * line in every scope, and comes back in its conversation on its model.
 */
export async function localLaunchTabSpec(
  scope: string,
  driver: string,
  driverLabel: string,
  model: string,
  cwd: string,
  runtime?: RuntimeTarget,
): Promise<Omit<TabEntry, "key">> {
  if (!runtime) await invoke("ensure_ollama_running");
  const { cmd, args } = await invoke<{ cmd: string; args: string[] }>(
    "prepare_local_launch",
    runtime ? { agent: driver, model, runtimeId: runtime.id } : { agent: driver, model },
  );
  if (runtime) await loadBeforeLaunch(runtime, model);
  // OpenCode is bound to its key directly; Claude Code through `ollama
  // launch` takes it behind the line (`localSessionTail`), which only the
  // launcher form can carry. On a runtime Claude Code is `claude` itself and
  // takes a plain `--session-id` after its line (`runtimeSessionTail`); Codex
  // there has no key (its line is not resumable).
  const viaLauncher = cmd === "ollama" && localDriverKeyed(driver);
  const direct = !!runtime && cmd === "claude" && localDriverKeyed(driver);
  const keyed = cmd === "opencode" || viaLauncher || direct;
  const sessionId = keyed ? crypto.randomUUID() : undefined;
  const spawnArgs = !sessionId ? args : viaLauncher ? [...args, ...localSessionTail(driver, sessionId)] : direct ? [...args, ...runtimeSessionTail(sessionId)] : args;
  const name = `${model} · ${driverLabel}`;
  return {
    label: runtime?.label ? `${name} · ${runtime.label}` : name,
    cmd,
    args: spawnArgs,
    // Nothing else here names the model — cmd/args are the resolved launcher —
    // so record it for the usage recap's per-model breakdown. It is a label,
    // not an authority: see the `hostBoundUid` note above (#150).
    env: { [envName("LOCAL_MODEL")]: model, ...(sessionId ? { [envName("TAB_UID")]: sessionId } : {}) },
    cwd,
    kind: "local_agent",
    localDriver: driver,
    hostBoundUid: await registerHostBoundTab(scope),
    ...(sessionId ? { sessionId } : {}),
    ...(runtime ? { localRuntime: runtime.id } : {}),
    ...(sessionId || mobileScope(scope)
      ? { localLaunch: { driver, model, args: [...args], ...(runtime ? { runtimeId: runtime.id } : {}) } }
      : {}),
  };
}

/** The drivers a tab on a machine's own model server can run (`host_spawn`'s table). */
export const HOST_MODEL_DRIVERS: readonly HostModelDriver[] = ["opencode", "claude", "codex"];

/** Whether `driver` (a `list_local_drivers` id) can run on its machine's model server. */
export function isHostModelDriver(driver: string): driver is HostModelDriver {
  return (HOST_MODEL_DRIVERS as readonly string[]).includes(driver);
}

/**
 * The tab of `model` on runtime `runtimeId`, run by `driver` ON the machine the
 * runtime is on (remote runtime chat, part 2 step 2c): a plain `agent` tab of
 * the project on host `hostId` (`primary` or a worker id), its session id and
 * wiring variables minted as any new agent tab's are (`buildStaticTabSpec`),
 * plus `hostModel`. The backend replaces the line at every spawn
 * (`PtyOptions.host_runtime`); nothing is forwarded, so nothing asks. The tab
 * is not host-bound (`hostBoundUid`): its CLI and its server are both there.
 */
export function hostModelTabSpec(opts: {
  hostId: string;
  driver: HostModelDriver;
  driverLabel: string;
  model: string;
  runtimeId: string;
  cwd: string;
  projectName: string;
}): Omit<TabEntry, "key"> {
  const { hostId, driver, driverLabel, model, runtimeId } = opts;
  const item = AGENT_ITEMS.find((row) => row.cmd === driver) ?? { label: driverLabel, cmd: driver, kind: "agent" as const };
  const base = buildStaticTabSpec(item, opts.cwd, opts.projectName, () => driverLabel);
  const hostModel: HostModel = { driver, model, runtimeId };
  return {
    ...base,
    label: `${model} · ${driverLabel}`,
    kind: "agent",
    cmd: driver,
    location: hostId === "primary" ? "remote" : `host:${hostId}`,
    hostModel,
  };
}
