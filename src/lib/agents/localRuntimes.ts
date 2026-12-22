import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  LocalRuntimeInfo,
  LocalRuntimeKind,
  LocalRuntimeProbe,
  RuntimeAnswer,
  RuntimeInstallEvent,
  RuntimeInstallOffer,
  FindRuntimeAnswer,
  RemoteRuntimeAnswer,
  RemoteRuntimeHost,
  RuntimeHostState,
  RuntimeMachine,
  RuntimeModel,
  RuntimeModelList,
  RuntimeProcessState,
  RuntimeUpdateOffer,
  RuntimePullEvent,
} from "../../types";
import type { TranslationKey } from "../i18n";
import { IS_HOST_MAC } from "../platform";

/**
 * The saved local-model runtimes besides Ollama (`docs/local_runtimes_plan.md`;
 * backend `commands/local_runtime.rs`). The renderer names a runtime by id only:
 * the address always comes from `settings.json` in the backend. Every command
 * refuses on a hosted server, so these reject there.
 */

export function listLocalRuntimes(): Promise<LocalRuntimeInfo[]> {
  return invoke<LocalRuntimeInfo[]>("list_local_runtimes");
}

export function addLocalRuntime(args: {
  kind: LocalRuntimeKind;
  baseUrl: string;
  label?: string | null;
  listenerUid?: number | null;
}): Promise<LocalRuntimeInfo> {
  return invoke<LocalRuntimeInfo>("add_local_runtime", {
    kind: args.kind,
    baseUrl: args.baseUrl,
    label: args.label ?? null,
    listenerUid: args.listenerUid ?? null,
  });
}

/** The most requests at once `setLocalRuntimeParallel` takes (`parallel::MAX_PARALLEL`). */
export const MAX_PARALLEL = 8;

/** Save how many requests one loaded model of the runtime `id` answers at once. It applies when the
 *  app next starts the llama.cpp server, or next loads the LM Studio model. */
export function setLocalRuntimeParallel(id: string, parallel: number): Promise<void> {
  return invoke<void>("set_local_runtime_parallel", { id, parallel });
}

/** Whether a runtime of that id was there. */
export function removeLocalRuntime(id: string): Promise<boolean> {
  return invoke<boolean>("remove_local_runtime", { id });
}

// ── A runtime on a connected machine (`commands/remote_runtime.rs`) ─────────
// The machine crosses as ids only (`RuntimeMachine`), the server as a port
// number: never an address, a host name or a socket.

/** The machines a runtime may name (project hosts and Machines entries), with
 *  whether each is connected and already named by a runtime. Dials nothing. */
export function remoteRuntimeHosts(): Promise<RemoteRuntimeHost[]> {
  return invoke<RemoteRuntimeHost[]>("remote_runtime_hosts");
}

/** The ids of a `remote_runtime_hosts` row, as the commands take them. */
export function machineOf(host: RemoteRuntimeHost): RuntimeMachine | null {
  if (host.source === "machine") return host.machineId ? { source: "machine", machineId: host.machineId } : null;
  return host.projectId ? { source: "project", projectId: host.projectId, ...(host.hostId ? { hostId: host.hostId } : {}) } : null;
}

/** Save a runtime on a connected machine, open its tunnel and list (U10). */
export function addRemoteRuntime(args: {
  kind: LocalRuntimeKind;
  machine: RuntimeMachine;
  remotePort: number;
  label?: string | null;
  remoteListenerUid?: number | null;
}): Promise<RemoteRuntimeAnswer> {
  return invoke<RemoteRuntimeAnswer>("add_remote_runtime", {
    kind: args.kind,
    machine: args.machine,
    remotePort: args.remotePort,
    remotePrefix: null,
    label: args.label ?? null,
    remoteListenerUid: args.remoteListenerUid ?? null,
  });
}

/** "Find models on <machine>": one owner check of port 8000 there, on a click. */
export function findRemoteRuntime(machine: RuntimeMachine, remoteListenerUid?: number | null): Promise<FindRuntimeAnswer> {
  return invoke<FindRuntimeAnswer>("find_remote_runtime", { machine, remoteListenerUid: remoteListenerUid ?? null });
}

/** Connect tunnel: open the runtime's forward (the owner check first) and list. */
export function openRuntimeTunnel(id: string): Promise<RemoteRuntimeAnswer> {
  return invoke<RemoteRuntimeAnswer>("open_runtime_tunnel", { id });
}

/** Disconnect: cancel the runtime's forward. Whether there was one. */
export function closeRuntimeTunnel(id: string): Promise<boolean> {
  return invoke<boolean>("close_runtime_tunnel", { id });
}

/** Save the runtime's API key in the OS keychain; lists again over an open tunnel. */
export function setRuntimeKey(id: string, key: string): Promise<RemoteRuntimeAnswer> {
  return invoke<RemoteRuntimeAnswer>("set_runtime_key", { id, key });
}

export function clearRuntimeKey(id: string): Promise<void> {
  return invoke<void>("clear_runtime_key", { id });
}

/** "Use this account's server": accept `uid`'s listener (null drops it). Cancels the tunnel. */
export function setRuntimeListenerUid(id: string, uid: number | null): Promise<void> {
  return invoke<void>("set_runtime_listener_uid", { id, uid });
}

/** A saved runtime on one of a project's hosts (`host_spawn::HostRuntimeMatch`). */
export interface ProjectHostRuntime {
  runtimeId: string;
  /** `primary` or a worker id. */
  hostId: string;
}

/** The saved runtimes whose machine is one of `projectId`'s hosts: a tab there
 *  can run on the runtime's own server (part 2, step 2c). Empty for a local or
 *  VM project. Dials nothing. */
export function runtimeHostsForProject(projectId: string): Promise<ProjectHostRuntime[]> {
  return invoke<ProjectHostRuntime[]>("runtime_hosts_for_project", { projectId });
}

/** A runtime this window may open a tab on through a tunnel. */
export function isHostBound(runtime: Pick<LocalRuntimeInfo, "host"> | undefined | null): boolean {
  return !!runtime?.host;
}

/** vLLM's default port, the one "Find" looks at and the Add dialog suggests for vLLM. */
export const VLLM_PORT = 8000;

export function probeLocalRuntime(id: string): Promise<LocalRuntimeProbe> {
  return invoke<LocalRuntimeProbe>("probe_local_runtime", { id });
}

/** Probe an address that is not saved yet (the Add dialog's Probe button). */
export function probeLocalRuntimeUrl(
  kind: LocalRuntimeKind,
  baseUrl: string,
  listenerUid?: number | null,
): Promise<LocalRuntimeProbe> {
  return invoke<LocalRuntimeProbe>("probe_local_runtime_url", {
    kind,
    baseUrl,
    listenerUid: listenerUid ?? null,
  });
}

export function listRuntimeModels(id: string): Promise<RuntimeModelList> {
  return invoke<RuntimeModelList>("list_runtime_models", { id });
}

/**
 * Load `model` into memory on the saved runtime `id`. Known when it is loaded;
 * unsupported with the reason code when the runtime cannot from here. Rejects
 * with `local_runtime_not_settled` when the runtime took the request but the
 * state did not arrive in time (read the residency again). Blocks until the
 * model is ready, so the caller shows its own busy state.
 */
export function loadRuntimeModel(id: string, model: string): Promise<RuntimeAnswer<null>> {
  return invoke<RuntimeAnswer<null>>("load_runtime_model", { id, model });
}

/** Unload `model` from memory on the saved runtime `id` (it stays on disk). */
export function unloadRuntimeModel(id: string, model: string): Promise<RuntimeAnswer<null>> {
  return invoke<RuntimeAnswer<null>>("unload_runtime_model", { id, model });
}

/** What the panel can offer for starting the saved runtime `id`, and whether this run started it. */
export function localRuntimeProcess(id: string): Promise<RuntimeProcessState> {
  return invoke<RuntimeProcessState>("local_runtime_process", { id });
}

/** The one-click install for a kind on this machine, or why there is none (no
 *  measured install, or no install sandbox: nothing is ever installed outside it). */
export function localRuntimeInstallOffer(kind: LocalRuntimeKind): Promise<RuntimeAnswer<RuntimeInstallOffer>> {
  return invoke<RuntimeAnswer<RuntimeInstallOffer>>("local_runtime_install_offer", { kind });
}

/** Install the program of the saved runtime `id`'s kind inside the install sandbox, into the
 *  app's own folder; its output arrives as `local-runtime-install-progress` events. The command
 *  and its download address are built in the backend. */
export function installLocalRuntime(id: string): Promise<RuntimeAnswer<null>> {
  return invoke<RuntimeAnswer<null>>("install_local_runtime", { id });
}

/** The version the program this app installed for the runtime `id` reports (asked in the probe sandbox). */
export function localRuntimeInstalledVersion(id: string): Promise<RuntimeAnswer<string>> {
  return invoke<RuntimeAnswer<string>>("local_runtime_installed_version", { id });
}

/** Whether the app's own copy of the program is older than what this release pins (a pinned
 *  kind), or may be (LM Studio, null/null). Cheap, no network; unsupported says why not (nothing
 *  to say when it is `up_to_date`). */
export function localRuntimeUpdateOffer(id: string): Promise<RuntimeAnswer<RuntimeUpdateOffer>> {
  return invoke<RuntimeAnswer<RuntimeUpdateOffer>>("local_runtime_update_offer", { id });
}

/** Update the app's own copy of the saved runtime `id`'s program, in the install sandbox; its
 *  output arrives as the same `local-runtime-install-progress` events an install emits. Refused
 *  (`stop_first`) while the app runs a runtime of that kind. */
export function updateLocalRuntime(id: string): Promise<RuntimeAnswer<null>> {
  return invoke<RuntimeAnswer<null>>("update_local_runtime", { id });
}

/** The event an install reports on. */
export const INSTALL_EVENT = "local-runtime-install-progress";

/** Subscribe to install output lines (use through `useTauriListener`). */
export function listenRuntimeInstall(cb: (event: RuntimeInstallEvent) => void): Promise<UnlistenFn> {
  return listen<RuntimeInstallEvent>(INSTALL_EVENT, (e) => cb(e.payload));
}

/** Start the saved runtime `id` on its saved loopback address and wait until it answers. */
export function startLocalRuntime(id: string): Promise<RuntimeAnswer<null>> {
  return invoke<RuntimeAnswer<null>>("start_local_runtime", { id });
}

/** Stop the runtime `id` when this run started it; a runtime the user started is refused (`not_started_here`). */
export function stopLocalRuntime(id: string): Promise<RuntimeAnswer<null>> {
  return invoke<RuntimeAnswer<null>>("stop_local_runtime", { id });
}

/** Download `model` (`user/repo[:quant]`, or a catalog name for Lemonade) onto the runtime and follow it to the end;
 *  progress arrives as `local-runtime-pull-progress` events. */
export function pullRuntimeModel(id: string, model: string): Promise<RuntimeAnswer<null>> {
  return invoke<RuntimeAnswer<null>>("pull_runtime_model", { id, model });
}

/** Delete `model` from the runtime `id` where it can (`no_delete_api`, `not_removable` otherwise). */
export function deleteRuntimeModel(id: string, model: string): Promise<RuntimeAnswer<null>> {
  return invoke<RuntimeAnswer<null>>("delete_runtime_model", { id, model });
}

/** The event a download reports on. */
export const PULL_EVENT = "local-runtime-pull-progress";

/** Subscribe to download progress (use through `useTauriListener`). */
export function listenRuntimePull(cb: (event: RuntimePullEvent) => void): Promise<UnlistenFn> {
  return listen<RuntimePullEvent>(PULL_EVENT, (e) => cb(e.payload));
}

/** The kinds this build knows, in the order shown. */
export const RUNTIME_KINDS: readonly LocalRuntimeKind[] = ["llama_server", "lmstudio", "lemonade", "omlx", "openai_compat"];

/** The kinds the Add dialog offers here: oMLX runs on a Mac only. A saved one is shown anywhere. */
export const OFFERED_KINDS: readonly LocalRuntimeKind[] = RUNTIME_KINDS.filter((k) => k !== "omlx" || IS_HOST_MAC);

/**
 * The documented default address a kind is suggested with (plan decision 10).
 * A suggestion only: the user's value always wins, and a kind whose port moves
 * between versions (llama-server) or is whatever the user runs (a generic
 * server) has none.
 */
export const SUGGESTED_ADDRESS: Record<LocalRuntimeKind, string | null> = {
  llama_server: null,
  lmstudio: "http://127.0.0.1:1234",
  lemonade: "http://127.0.0.1:13305",
  omlx: "http://127.0.0.1:8000",
  openai_compat: null,
};

/** The kinds a model can be downloaded onto from here. oMLX's downloads are in its admin API, which this app never asks. */
export const DOWNLOAD_KINDS: readonly string[] = ["llama_server", "lmstudio", "lemonade"];

/** The kinds this app can install and start itself (the backend's install offer says whether it can here). */
export const INSTALLABLE_KINDS: readonly LocalRuntimeKind[] = ["llama_server", "lmstudio", "lemonade"];

/**
 * The address a runtime installed from the Local models page is saved with. The app starts its own
 * copy on that port (`--port`), so llama-server, which has no suggestion for a server the user runs,
 * gets its documented default here.
 */
export function installAddress(kind: LocalRuntimeKind): string {
  return SUGGESTED_ADDRESS[kind] ?? "http://127.0.0.1:8080";
}

export function isKnownKind(kind: string): kind is LocalRuntimeKind {
  return (RUNTIME_KINDS as readonly string[]).includes(kind);
}

/** The i18n key of a kind's name; a kind this build does not know has none. */
export function kindLabelKey(kind: string): TranslationKey | null {
  return isKnownKind(kind) ? (`localRuntime.kind.${kind}` as TranslationKey) : null;
}

/** The section id of a runtime's tab in the Models view. */
export function runtimeSection(id: string): `runtime:${string}` {
  return `runtime:${id}`;
}

/** The runtime id a Models-view section names, or null for the fixed tabs. */
export function runtimeIdOfSection(section: string): string | null {
  return section.startsWith("runtime:") ? section.slice("runtime:".length) : null;
}

/** The code of a backend error string: `<code>` or `<code>: <English detail>`. */
export function runtimeErrorCode(err: unknown): string {
  const text = String(err instanceof Error ? err.message : err);
  const at = text.indexOf(": ");
  return (at < 0 ? text : text.slice(0, at)).trim();
}

/** The detail after the code, when the backend gave one. */
export function runtimeErrorDetail(err: unknown): string | null {
  const text = String(err instanceof Error ? err.message : err);
  const at = text.indexOf(": ");
  return at < 0 ? null : text.slice(at + 2).trim() || null;
}

const KNOWN_ERROR_CODES = new Set([
  "local_runtime_server_refused",
  "local_runtime_unknown",
  "local_runtime_unsupported_kind",
  "local_runtime_invalid",
  "local_runtime_invalid_url",
  "local_runtime_https_refused",
  "local_runtime_remote_refused",
  "local_runtime_invalid_label",
  "local_runtime_duplicate",
  "local_runtime_too_many",
  "local_runtime_listener_refused",
  "local_runtime_bad_response",
  "local_runtime_model_not_listed",
  "local_runtime_model_required",
  "local_runtime_not_settled",
  "local_runtime_load_failed",
  "local_runtime_busy",
  "local_runtime_start_failed",
  "local_runtime_start_timeout",
  "local_runtime_stop_failed",
  "local_runtime_invalid_model_ref",
  "local_runtime_pull_failed",
  "local_runtime_install_failed",
  "local_runtime_version_failed",
  "local_runtime_driver_not_offered",
  "local_runtime_driver_not_wired",
  "local_runtime_api_missing",
  "local_runtime_launch_refused",
  "local_runtime_not_here",
  "local_runtime_invalid_model",
  "local_runtime_model_lacks_tools",
  "local_runtime_unknown_machine",
  "local_runtime_host_disconnected",
  "local_runtime_not_host_bound",
  "local_runtime_tunnel_down",
  "local_runtime_needs_key",
  "local_runtime_key_rejected",
  "local_runtime_not_omlx",
  "local_runtime_remote_no_process",
  "local_runtime_tunnel_declined",
  "local_runtime_host_state",
  "local_runtime_unsupported_os",
  "local_runtime_owner_unknown",
  "local_runtime_not_answering",
  "local_runtime_key_not_delivered",
  "not_running",
]);

/** The machine-connection refusals (`machine-connection:<token>`), worded. */
const MACHINE_ERROR_KEYS: Record<string, TranslationKey> = {
  unknown: "machineConnection.err.unknown",
  "not-armed": "machineConnection.err.notArmed",
  "unsupported-os": "machineConnection.err.unsupportedOs",
};

/** The i18n key of a `machine-connection:*` refusal, or null for anything else. */
export function machineErrorKey(err: unknown): TranslationKey | null {
  const m = /^machine-connection:([a-z-]+)/u.exec(runtimeErrorCode(err).trim());
  return (m && MACHINE_ERROR_KEYS[m[1]]) || null;
}

/** The i18n key of a host-bound runtime's state line. */
export function hostStateKey(state: RuntimeHostState): TranslationKey {
  return HOST_STATE_KEYS[state];
}

const HOST_STATE_KEYS: Record<RuntimeHostState, TranslationKey> = {
  unsupported_os: "localRuntime.status.unsupportedOs",
  host_disconnected: "localRuntime.status.hostDisconnected",
  tunnel_down: "localRuntime.status.tunnelDown",
  listener_refused: "localRuntime.status.listenerRefused",
  owner_unknown: "localRuntime.status.ownerUnknown",
  not_answering: "localRuntime.status.notAnswering",
  needs_key: "localRuntime.status.needsKey",
  ok: "localRuntime.status.onHost",
};

/** The i18n key wording a backend error code, or null for one this build does not know. */
export function errorKey(err: unknown): TranslationKey | null {
  const code = runtimeErrorCode(err);
  return KNOWN_ERROR_CODES.has(code) ? (`localRuntime.err.${code}` as TranslationKey) : null;
}

const KNOWN_WHY = new Set([
  "engine_unidentified",
  "no_capability_listing",
  "no_residency_api",
  "no_load_api",
  "no_pull_api",
  "no_delete_api",
  "locality_unattested",
  "ollama_own_commands",
  "ollama_own_launch",
  "model_not_loaded",
  "not_router",
  "not_built_yet",
  "not_removable",
  "not_installed",
  "no_start",
  "not_local_address",
  "already_running",
  "not_started_here",
  "no_install",
  "install_unmeasured",
  "intel_mac_unsupported",
  "fence_unavailable",
  "up_to_date",
  "stop_first",
  "other_machine",
]);

/** The i18n key wording an Unsupported reason code, or null for an unknown one. */
export function whyKey(code: string): TranslationKey | null {
  return KNOWN_WHY.has(code) ? (`localRuntime.why.${code}` as TranslationKey) : null;
}

/** The reason codes of a driver row that is not offered on a runtime
 *  (`LocalDriverInfo.reason`); a runtime's own error and unsupported codes are
 *  worded by `errorKey` and `whyKey`. */
/** `list_local_drivers`' reason for an agent not installed on this computer:
 *  the + menu and the Find dialog leave such an agent out (U20); the Models
 *  view's "Open with" still shows it. */
export const NOT_INSTALLED = "not_installed";

const KNOWN_DRIVER_WHY = new Set([
  "not_offered_on_runtime",
  "not_wired_yet",
  "not_installed",
  "model_lacks_tools",
  "needs_chat_api",
  "needs_responses_api",
  "needs_messages_api",
]);

/** The i18n key wording why a driver row is withheld on a runtime, or null for a code this build does not know. */
export function driverReasonKey(code: string): TranslationKey | null {
  if (KNOWN_DRIVER_WHY.has(code)) return `localRuntime.open.why.${code}` as TranslationKey;
  if (KNOWN_ERROR_CODES.has(code)) return `localRuntime.err.${code}` as TranslationKey;
  return whyKey(code);
}

/** The runtime-scoped entry of `root_excluded_models` for `model` on runtime `id`
 *  (`<runtimeId>/<model>`): Ollama's own entries are bare model names, so the
 *  two never collide and the persisted list round-trips. */
export function rootExcludedEntry(runtimeId: string, model: string): string {
  return `${runtimeId}/${model}`;
}

/** The known value of an answer, or null when the runtime cannot say. */
export function knownOf<T>(answer: RuntimeAnswer<T> | undefined): T | null {
  return answer && answer.state === "known" ? answer.value : null;
}

/** How a runtime reads right now, in the words the menu and the panel share. */
export type RuntimePhase =
  | "loading"
  | "up"
  | "down"
  | "refused"
  | "error"
  | "unsupported_kind"
  | "invalid";

/**
 * What a runtime's model listing said, as the + menu's runtime groups read it
 * (`components/tabs/runtimeModelGroups`): its models with what the runtime
 * reports about memory, or that it did not answer. A runtime on this computer
 * is listed when the menu opens (`stores/localRuntimes` `listModels`).
 */
export type RuntimeListing =
  | {
      state: "up";
      models: RuntimeModel[];
      /** Ids in memory, or null when the runtime cannot say. */
      resident: string[] | null;
      /** Whether a model can be loaded from here (`RuntimeTarget.load`). */
      load: RuntimeAnswer<null> | null;
    }
  /** `not_running`: nothing answers on the saved address. */
  | { state: "down" }
  /** Any other failure, or a record that is never dialled: the backend's error string. */
  | { state: "failed"; error: unknown };

/** A `list_runtime_models` answer (or its rejection) as a listing. */
export function listingOf(answer: { v: RuntimeModelList } | { e: unknown }): RuntimeListing {
  if ("e" in answer) return phaseOfError(answer.e) === "down" ? { state: "down" } : { state: "failed", error: answer.e };
  const list = answer.v;
  return {
    state: "up",
    models: knownOf(list.models) ?? [],
    resident: knownOf(list.resident),
    load: list.load ?? null,
  };
}

/** The phase an error string puts a runtime in. `not_running` is the only "down". */
export function phaseOfError(err: unknown): RuntimePhase {
  const code = runtimeErrorCode(err);
  if (code === "not_running") return "down";
  if (code === "local_runtime_listener_refused") return "refused";
  return "error";
}
