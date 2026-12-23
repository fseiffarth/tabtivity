/** A saved local-model runtime as `settings.json` holds it
 *  (`Settings::local_runtimes`, backend `schema::settings::LocalRuntimeSetting`).
 *  Unvalidated: the UI reads `list_local_runtimes` instead. */
export interface LocalRuntimeSetting {
  id: string;
  kind: string;
  base_url: string;
  listener_uid?: number;
  label?: string;
}

/** The runtime kinds (`services::local_runtime::RuntimeKind`). */
export type LocalRuntimeKind = "llama_server" | "lmstudio" | "lemonade" | "omlx" | "openai_compat";

/** One answer of the runtime seam: known, or a reason code (`WHY_*` in
 *  `services::local_runtime`) the UI words. */
export type RuntimeAnswer<T> = { state: "known"; value: T } | { state: "unsupported"; value: string };

/** `list_local_runtimes` / `add_local_runtime` row. `kind` is as saved (a
 *  kind this build does not know arrives as written, status `unsupported_kind`). */
export interface LocalRuntimeInfo {
  id: string;
  kind: string;
  label: string | null;
  /** Canonical `http://host:port[/prefix]`; null unless status is `ok`. */
  baseUrl: string | null;
  listenerUid: number | null;
  remote: boolean;
  status: "ok" | "unsupported_kind" | "invalid";
  /** The error string (`local_runtime_*` code, `: ` detail) unless `ok`. */
  problem: string | null;
  /** A runtime on a connected machine (`services::local_runtime::host_bound`
   *  `HostInfo`): which machine, its state, whether a key is saved. Absent for
   *  a runtime on this computer. */
  host?: RuntimeHostInfo;
  /** Whether a key is saved, for a runtime on this computer that takes one (oMLX);
   *  absent for any other. The key itself never crosses. */
  hasKey?: boolean;
  /** How many requests one loaded model answers at once, for a runtime that takes the
   *  setting (llama.cpp on this computer, LM Studio); absent for any other. */
  parallel?: number;
}

/** The one state vocabulary of a runtime on a connected machine (plan decision 16). */
export type RuntimeHostState =
  | "unsupported_os"
  | "host_disconnected"
  | "tunnel_down"
  | "listener_refused"
  | "owner_unknown"
  | "not_answering"
  | "needs_key"
  | "ok";

/** Where the machine of a host-bound runtime is configured. */
export type RuntimeHostSource =
  | { kind: "project_host"; projectId: string; hostId: string }
  | { kind: "global_machine"; id: string };

/** What a host-bound runtime listed last (`tunnel::LastListing`): the + menu
 *  shows it with nothing dialled. `at` is seconds since the epoch. */
export interface RuntimeLastListing {
  models: { id: string; contextLength?: number }[];
  routes?: { chat?: boolean; responses?: boolean; messages?: boolean };
  at: number;
}

/** `LocalRuntimeInfo.host`. Never the key, never an SSH host name where the machine has a label. */
export interface RuntimeHostInfo {
  /** The machine's display label. */
  label: string;
  remotePort: number;
  state: RuntimeHostState;
  /** A key is saved (the key itself never crosses). */
  hasKey: boolean;
  source: RuntimeHostSource;
  /** With `listener_refused`: whose listener the owner check found. */
  note?: { uid: number; account?: string | null };
  lastListing?: RuntimeLastListing;
}

/** A machine as the renderer names it to the runtime commands: ids only. */
export type RuntimeMachine =
  | { source: "project"; projectId: string; hostId?: string }
  | { source: "machine"; machineId: string };

/** `remote_runtime_hosts` row: a machine a runtime may name. */
export interface RemoteRuntimeHost {
  source: "project" | "machine";
  projectId?: string;
  hostId?: string;
  machineId?: string;
  label: string;
  connected: boolean;
  hasRuntime: boolean;
}

/** What Add, Connect tunnel and a key change answer. */
export interface RemoteRuntimeAnswer {
  runtime: LocalRuntimeInfo;
  problem?: string;
}

/** What "Find models on <machine>" found (`find_remote_runtime`). */
export type FindRuntimeAnswer =
  | { found: "added"; runtime: LocalRuntimeInfo; problem?: string }
  | { found: "other_account"; uid: number; account?: string | null }
  | { found: "nobody" }
  | { found: "owner_unknown" };

export type RuntimeEndpointState = "present" | "absent" | "unknown";

/** `probe_local_runtime` / `probe_local_runtime_url`. */
export interface LocalRuntimeProbe {
  engine: RuntimeAnswer<{ engine: string; version: string | null }>;
  endpoints: RuntimeAnswer<{ chat: RuntimeEndpointState; responses: RuntimeEndpointState; messages: RuntimeEndpointState; infill: RuntimeEndpointState }>;
  modelCount: RuntimeAnswer<number>;
}

/** One model of a runtime (`services::local_runtime::RuntimeModel`). */
export interface RuntimeModel {
  id: string;
  size: number | null;
  contextLength: number | null;
}

/** `list_runtime_models`. */
export interface RuntimeModelList {
  models: RuntimeAnswer<RuntimeModel[]>;
  resident: RuntimeAnswer<string[]>;
  /** `known` when a model can be loaded and unloaded from here, else the reason code. */
  load: RuntimeAnswer<null>;
  /** The ids Delete works on, or why the runtime has no delete (`no_delete_api`, `not_router`).
   *  A listed model missing from a `known` list is one the runtime will not remove. */
  removable: RuntimeAnswer<string[]>;
}

/** `local_runtime_process`: what the panel can offer for starting the runtime. */
export interface RuntimeProcessState {
  /** `known` when this app can start it from here, else the reason code (`not_installed`
   *  turns into an install offer). */
  start: RuntimeAnswer<null>;
  /** This run started it and still holds it, so Stop works. */
  owned: boolean;
}

/** `local_runtime_install_offer`: an install the backend runs in the install sandbox
 *  (the command and its address never leave it). */
export interface RuntimeInstallOffer {
  /** The pinned upstream version, when the install pins one. */
  version: string | null;
}

/** `local_runtime_update_offer`: a newer program than the app's own copy. A pinned kind (llama.cpp,
 *  Lemonade) names both versions; LM Studio has no pin, so both are null: the update reruns the
 *  vendor's installer, and nobody knows beforehand whether a newer one exists. */
export interface RuntimeUpdateOffer {
  /** The version folder the app's copy sits in, null for an unpinned kind. */
  installed: string | null;
  /** The version this app release pins, null for an unpinned kind. */
  target: string | null;
}

/** The `local-runtime-install-progress` event of an install (or an update): one output line. */
export interface RuntimeInstallEvent {
  id: string;
  line: string;
}

/** The `local-runtime-pull-progress` event of a download. */
export interface RuntimePullEvent {
  id: string;
  model: string;
  /** `starting`, `downloading` or `done`. */
  status: string;
  completed: number | null;
  total: number | null;
}
