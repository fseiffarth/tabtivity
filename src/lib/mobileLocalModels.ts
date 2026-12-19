import { invoke } from "@tauri-apps/api/core";
import { useSettingsStore } from "../stores/settings";
import { useOllamaActivityStore } from "../stores/agents/ollamaActivity";
import type { LocalRuntimeInfo, RuntimeModelList } from "../types";
import { listLocalRuntimes, listRuntimeModels, loadRuntimeModel, unloadRuntimeModel, isKnownKind, knownOf, runtimeErrorCode } from "./agents/localRuntimes";
import { otherRuntimesOn } from "./agents/otherRuntimes";
import { MOBILE_HOST_KEY } from "./brand";

/**
 * The desktop half of "local models from the phone"
 * (`docs/done/mobile_local_model_control_plan.md`): the sidecar's
 * `DesktopRequest::LocalModels` / `LocalModelMutate`, answered from the Tauri
 * Ollama commands so a load the phone starts shows on every desktop surface
 * (`ollama-load-progress`).
 *
 * The phone may list, load, unload and start — nothing else. This module never
 * names a pull, delete, pause or `load_ollama_model` command; a load goes
 * through `load_installed_ollama_model`, which refuses any name `/api/tags`
 * does not list (the real no-download guarantee). Only error **codes** leave
 * here, never an error's text.
 *
 * The saved runtimes besides Ollama (`docs/local_runtimes_plan.md`, Phase 5)
 * ride the same two requests: the list gains a `runtimes` array, and a load or
 * unload with a `runtime` id goes through `load_runtime_model` /
 * `unload_runtime_model`. The phone gets a runtime's id and name, its kind and
 * state as codes and its model ids — never an address, a path or what a
 * runtime said. Start, stop, pull, delete and install are not named here.
 */

export type LocalServerState = "running" | "starting" | "stopped" | "unreachable" | "not_installed";
export type LocalModelState = "idle" | "loading" | "loaded" | "failed";

export interface MobileLocalModel {
  name: string;
  size: number;
  parameter_size: string | null;
  quantization: string | null;
  state: LocalModelState;
  /** Bytes held while resident; only when `loaded`. */
  loaded_size?: number;
  /** Of those, the bytes on the GPU; only when `loaded`. */
  vram?: number;
  /** Kept resident with no expiry (`keep_alive: -1`); only when `loaded`. */
  pinned?: boolean;
  /** Whole seconds until Ollama unloads it; only when `loaded`. */
  expires_in?: number | null;
  /** The model the phone's ＋ "Local model" group drives. */
  for_tabs: boolean;
  /** An Ollama cloud model: listed, never loaded or unloaded. */
  remote: boolean;
}

/** How a saved runtime reads: `down` is "not running" (it can be started on the
 *  desktop only), `refused` the owner gate's refusal, `unavailable` anything
 *  else (an unsupported kind, a record that does not validate, no answer). */
export type MobileRuntimeState = "running" | "down" | "refused" | "unavailable";
/** `unknown`: the runtime does not report what is in memory. */
export type MobileRuntimeModelState = "unknown" | "idle" | "loading" | "loaded" | "failed";

export interface MobileRuntimeModel {
  name: string;
  /** Bytes on disk, only when the runtime says (never a made-up zero). */
  size?: number;
  /** The context window the runtime reports for it, only when it does. */
  context_length?: number;
  state: MobileRuntimeModelState;
}

export interface MobileLocalRuntime {
  /** The `rt-…` id; the only handle the phone has on a runtime. */
  id: string;
  /** The user's name for it; "" when it has none (the phone names the kind). */
  label: string;
  /** `llama_server`, `lmstudio`, `lemonade`, `omlx`, `openai_compat`, else `other`. */
  kind: string;
  state: MobileRuntimeState;
  /** Load and unload work on this runtime from here. */
  can_load: boolean;
  /** Why not (a code), while `running` and not `can_load`. */
  load_why?: string;
  models: MobileRuntimeModel[];
}

export interface MobileLocalModelList {
  server: LocalServerState;
  can_start: boolean;
  start_failed: boolean;
  models: MobileLocalModel[];
  /** The saved runtimes besides Ollama; absent when none is saved. */
  runtimes?: MobileLocalRuntime[];
}

export type LocalModelAction =
  | { type: "load" | "unload"; model: string }
  | { type: "runtime_load" | "runtime_unload"; runtime: string; model: string }
  | { type: "start" };

export type LocalModelsResponse =
  | ({ status: "local_models" } & MobileLocalModelList)
  | { status: "error"; code: string; message: string };

/** The fields of the backend's `OllamaModelInfo` read here (snake_case, as the
 *  command serializes them). */
interface OllamaRow {
  name: string;
  size: number;
  parameter_size?: string | null;
  quantization?: string | null;
  running: boolean;
  size_vram: number;
  loaded_size?: number;
  pinned?: boolean;
  expires_in_secs?: number | null;
  remote?: boolean;
}

/** The phone lists at most this many models (the sidecar caps it again). */
const MAX_ROWS = 64;

/** Codes the backend's phone commands refuse with; anything else they fail
 *  with is prose and crosses as `unreachable`. */
const BACKEND_CODES = new Set(["ollama_not_running", "model_not_installed", "model_not_local"]);

/** Fixed English for each refusal. The sidecar forwards only the code; the
 *  message is for the desktop's own logs and never carries an error's text. */
const MESSAGES: Record<string, string> = {
  local_models_disabled: "Local models from the phone are switched off on the desktop",
  ollama_not_running: "Ollama is not running",
  model_not_installed: "That model is not installed",
  model_not_local: "That model runs in the cloud",
  model_loading: "That model is still loading",
  start_unavailable: "Ollama cannot be started from the phone",
  unreachable: "Ollama did not answer",
  runtime_not_found: "That runtime is not saved on the desktop",
  runtime_not_running: "That runtime is not running",
  runtime_refused: "The desktop refused to talk to that runtime",
  runtime_unsupported: "That runtime cannot load or unload models from here",
  runtime_failed: "That runtime did not answer",
};

function refusal(code: string): LocalModelsResponse {
  return { status: "error", code, message: MESSAGES[code] ?? MESSAGES.unreachable };
}

/** The host-wide switch. Unset is ON (like `mail_read`); only an explicit
 *  `false` closes it. The sidecar reads the same key per request; this repeats
 *  it so a window is never the way around it. */
export function localModelsAllowed(): boolean {
  return useSettingsStore.getState().settings?.[MOBILE_HOST_KEY]?.local_models !== false;
}

/**
 * Whether `listed` (an `/api/tags` name, always tagged) is the model `wanted`
 * names: exact, or `wanted:latest` for an untagged ref. The backend's
 * `installed_match`, repeated: "untagged" means no `:` in the last path
 * segment, so a registry port (`reg:5000/ns/m`) is not mistaken for a tag —
 * which `introData.sameModel` would. Never a prefix (`qwen3` ≠ `qwen3.5:9b`).
 */
export function isListedModel(listed: string, wanted: string): boolean {
  if (listed === wanted) return true;
  const leaf = wanted.slice(wanted.lastIndexOf("/") + 1);
  return !leaf.includes(":") && listed === `${wanted}:latest`;
}

/** The desktop's load state for a listed model: an entry under its own name
 *  first, then one under any name that means it (a desktop load of `llama3`
 *  reports as `llama3`, not `llama3:latest`). */
function loadStateOf(listed: string, loads: Record<string, "loading" | "error">): "loading" | "error" | undefined {
  if (loads[listed]) return loads[listed];
  const states = Object.entries(loads).filter(([key]) => isListedModel(listed, key)).map(([, state]) => state);
  return states.includes("loading") ? "loading" : states[0];
}

// A Start the phone asked for runs past its answer (it can take 16 s or more);
// these two say how it is going. A window reload loses them — accepted.
let startPending: Promise<void> | null = null;
let startFailed = false;

type Snapshot = { ok: true; rows: OllamaRow[] } | { ok: false; server: LocalServerState };

/** One list read, classified. Every failure becomes a server state — never
 *  text: `not_running` at a local address is stopped (or not installed), and
 *  a remote address, a bad `ollama_host` or a local server answering with an
 *  error is unreachable, which nothing on the phone can fix. */
async function snapshot(): Promise<Snapshot> {
  try {
    const rows = await invoke<OllamaRow[]>("list_ollama_models_detailed");
    return { ok: true, rows: Array.isArray(rows) ? rows : [] };
  } catch (error) {
    const kind = await invoke<string>("ollama_server_kind").catch(() => null);
    if (kind !== "local" || error !== "not_running") return { ok: false, server: "unreachable" };
    const installed = await invoke<boolean>("ollama_is_installed").catch(() => false);
    return { ok: false, server: installed === true ? "stopped" : "not_installed" };
  }
}

function listFrom(snap: Snapshot): MobileLocalModelList {
  if (!snap.ok) {
    const server = startPending ? "starting" : snap.server;
    return {
      server,
      can_start: server === "stopped",
      start_failed: startFailed && server !== "starting",
      models: [],
    };
  }
  startFailed = false;
  const settings = useSettingsStore.getState().settings;
  const tabsModel = settings?.ollama_roles?.tabs ?? settings?.ollama_model;
  const { loads } = useOllamaActivityStore.getState();
  const models = snap.rows
    .filter((row) => typeof row?.name === "string" && row.name !== "")
    .slice(0, MAX_ROWS)
    .map((row): MobileLocalModel => {
      const base = {
        name: row.name,
        size: Number(row.size) || 0,
        parameter_size: row.parameter_size ?? null,
        quantization: row.quantization ?? null,
        for_tabs: !!tabsModel && isListedModel(row.name, tabsModel),
        remote: row.remote === true,
      };
      // Resident wins over the load map, which can be stale.
      if (row.running) {
        return {
          ...base,
          state: "loaded",
          loaded_size: Number(row.loaded_size) || 0,
          vram: Number(row.size_vram) || 0,
          pinned: row.pinned === true,
          expires_in: row.pinned === true ? null : row.expires_in_secs ?? null,
        };
      }
      const load = loadStateOf(row.name, loads);
      return { ...base, state: load === "loading" ? "loading" : load === "error" ? "failed" : "idle" };
    });
  return { server: "running", can_start: false, start_failed: false, models };
}

// ── Saved runtimes besides Ollama ───────────────────────────────────────────

/** A runtime id's shape (`local_runtime::id_ok`): checked again before one is
 *  looked up, so nothing else is ever handed to a command. */
const RUNTIME_ID = /^rt-[a-z0-9]{4,32}$/;

/** The desktop's model-name charset (`validate_model_name`) with the sidecar's
 *  cap (`MAX_MODEL_REF`): a runtime's id outside it is hidden, never admitted. */
export function modelRefOk(model: unknown): model is string {
  return typeof model === "string"
    && model.length >= 1 && model.length <= 200
    && !model.startsWith("/") && !model.includes("..")
    && /^[A-Za-z0-9._:/@-]+$/.test(model);
}

/** One runtime's reading may take this long before it counts as not answering,
 *  so a runtime that hangs never holds the phone's whole list up (the window
 *  answers within 8 s). */
const RUNTIME_READ_MS = 5_000;
/** An unload answers the phone at this point at the latest and runs on. */
const UNLOAD_WAIT_MS = 6_000;

/** What the phone's own loads are doing, by runtime and model: `loading` while
 *  `load_runtime_model` is out (it blocks until the model is in memory, which
 *  can take minutes), `failed` after one ended without a model in memory. A
 *  resident model needs neither. A window reload loses it — accepted, as for
 *  Ollama's start. */
const runtimeLoads = new Map<string, "loading" | "failed">();
const loadKey = (runtime: string, model: string) => `${runtime}\n${model}`;

/** Resolve with `promise`, or reject once `ms` has passed. */
function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (reason: unknown) => { clearTimeout(timer); reject(reason); },
    );
  });
}

/** `promise`'s value, or `null` once `ms` has passed with it still pending (it
 *  runs on); a rejection rejects. */
function waitAtMost<T>(promise: Promise<T>, ms: number): Promise<{ value: T } | null> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve({ value }); },
      (reason: unknown) => { clearTimeout(timer); reject(reason); },
    );
  });
}

/** Why a runtime's Load/Unload is withheld, as the codes the phone words. */
const LOAD_WHY = new Set(["no_load_api", "not_router", "not_built_yet", "engine_unidentified"]);

/** A backend error of a runtime call as the code the phone may see — never its text. */
function runtimeCodeOf(error: unknown): string {
  switch (runtimeErrorCode(error)) {
    case "not_running": return "runtime_not_running";
    case "local_runtime_listener_refused": return "runtime_refused";
    case "local_runtime_unknown": return "runtime_not_found";
    case "local_runtime_model_not_listed": return "model_not_installed";
    default: return "runtime_failed";
  }
}

/** The state a failed reading puts a runtime in. */
function stateOfError(error: unknown): MobileRuntimeState {
  const code = runtimeErrorCode(error);
  if (code === "not_running") return "down";
  if (code === "local_runtime_listener_refused") return "refused";
  return "unavailable";
}

/** The saved runtimes; none while they are switched off (`otherRuntimes`), or where the command refuses (a hosted server) or fails. */
async function savedRuntimes(): Promise<LocalRuntimeInfo[]> {
  if (!otherRuntimesOn()) return [];
  try {
    const rows = await listLocalRuntimes();
    return Array.isArray(rows) ? rows.filter((row) => typeof row?.id === "string" && RUNTIME_ID.test(row.id)) : [];
  } catch {
    return [];
  }
}

async function runtimeGroup(info: LocalRuntimeInfo): Promise<MobileLocalRuntime> {
  const base = {
    id: info.id,
    label: (info.label ?? "").slice(0, 48),
    kind: isKnownKind(info.kind) ? info.kind : "other",
  };
  // A kind this build does not know, or a record that does not validate, is
  // listed and never dialled.
  if (info.status !== "ok") return { ...base, state: "unavailable", can_load: false, models: [] };
  let list: RuntimeModelList;
  try {
    list = await within(listRuntimeModels(info.id), RUNTIME_READ_MS);
  } catch (error) {
    return { ...base, state: stateOfError(error), can_load: false, models: [] };
  }
  const resident = knownOf(list.resident);
  const models = (knownOf(list.models) ?? [])
    .filter((row) => modelRefOk(row?.id))
    .slice(0, MAX_ROWS)
    .map((row): MobileRuntimeModel => {
      const key = loadKey(info.id, row.id);
      const here = resident ? resident.includes(row.id) : null;
      // Resident wins over the load map, which can be stale.
      if (here === true) runtimeLoads.delete(key);
      const mark = here === true ? undefined : runtimeLoads.get(key);
      const state: MobileRuntimeModelState = here === true ? "loaded" : mark ?? (here === false ? "idle" : "unknown");
      return {
        name: row.id,
        ...(typeof row.size === "number" && row.size > 0 ? { size: row.size } : {}),
        ...(typeof row.contextLength === "number" && row.contextLength > 0 ? { context_length: row.contextLength } : {}),
        state,
      };
    });
  const canLoad = list.load?.state === "known";
  const why = list.load?.state === "unsupported" ? list.load.value : null;
  return {
    ...base,
    state: "running",
    can_load: canLoad,
    ...(!canLoad ? { load_why: why && LOAD_WHY.has(why) ? why : "unsupported" } : {}),
    models,
  };
}

/** Every saved runtime, in the order the desktop lists them; a runtime that is
 *  down is still there. Forgets the load marks of runtimes that are gone. */
async function runtimeGroups(): Promise<MobileLocalRuntime[]> {
  const saved = await savedRuntimes();
  const groups = await Promise.all(saved.map(runtimeGroup));
  const ids = new Set(saved.map((row) => row.id));
  for (const key of [...runtimeLoads.keys()]) if (!ids.has(key.slice(0, key.indexOf("\n")))) runtimeLoads.delete(key);
  return groups;
}

/** The answer: Ollama's list, and the runtimes' beside it when any is saved. */
async function answer(snap?: Snapshot): Promise<LocalModelsResponse> {
  const [read, runtimes] = await Promise.all([snap ?? snapshot(), runtimeGroups()]);
  return { status: "local_models", ...listFrom(read), ...(runtimes.length > 0 ? { runtimes } : {}) };
}

/** `runtime_load` / `runtime_unload`: a model the runtime lists, on a runtime
 *  that is saved and says it can. A load answers at once and runs on; an unload
 *  answers when the runtime has (or after a few seconds, still running). */
async function runtimeMutate(action: { type: "runtime_load" | "runtime_unload"; runtime: string; model: string }): Promise<LocalModelsResponse> {
  const { runtime: id, model } = action;
  if (typeof id !== "string" || !RUNTIME_ID.test(id)) return refusal("runtime_not_found");
  if (!modelRefOk(model)) return refusal("model_not_installed");
  const info = (await savedRuntimes()).find((row) => row.id === id);
  if (!info) return refusal("runtime_not_found");
  if (info.status !== "ok") return refusal("runtime_failed");
  let list: RuntimeModelList;
  try {
    list = await within(listRuntimeModels(id), RUNTIME_READ_MS);
  } catch (error) {
    return refusal(runtimeCodeOf(error));
  }
  // The runtime's own spelling, exactly: no `:latest` guess as for Ollama.
  if (!knownOf(list.models)?.some((row) => row.id === model)) return refusal("model_not_installed");
  if (list.load?.state !== "known") return refusal("runtime_unsupported");
  const key = loadKey(id, model);
  const resident = knownOf(list.resident)?.includes(model) ?? null;
  if (action.type === "runtime_load") {
    if (resident === true || runtimeLoads.get(key) === "loading") return answer();
    runtimeLoads.set(key, "loading");
    // Not awaited: the call returns when the model is in memory (minutes for a
    // big one). The phone follows it by reading the list.
    void loadRuntimeModel(id, model).then(
      (done) => { if (done.state === "known") runtimeLoads.delete(key); else runtimeLoads.set(key, "failed"); },
      () => { runtimeLoads.set(key, "failed"); },
    );
    return answer();
  }
  // A load in flight is not cut short; a model that is not in memory has
  // nothing to unload.
  if (runtimeLoads.get(key) === "loading") return refusal("model_loading");
  if (resident === false) return answer();
  try {
    // `null`: still unloading when the phone's answer is due; the list says when it ends.
    const done = await waitAtMost(unloadRuntimeModel(id, model), UNLOAD_WAIT_MS);
    if (done && done.value.state !== "known") return refusal("runtime_unsupported");
  } catch (error) {
    return refusal(runtimeCodeOf(error));
  }
  runtimeLoads.delete(key);
  return answer();
}

/** `DesktopRequest::LocalModels`. */
export async function localModelsList(): Promise<LocalModelsResponse> {
  if (!localModelsAllowed()) return refusal("local_models_disabled");
  return answer();
}

/** A backend refusal as a code the phone may see. */
function codeOf(error: unknown): string {
  return typeof error === "string" && BACKEND_CODES.has(error) ? error : "unreachable";
}

/**
 * `DesktopRequest::LocalModelMutate`. Load and Start answer at once and run
 * on; the phone follows them by polling the list. Every success answers with
 * a fresh list.
 */
export async function localModelMutate(action: LocalModelAction): Promise<LocalModelsResponse> {
  if (!localModelsAllowed()) return refusal("local_models_disabled");
  if (action.type === "runtime_load" || action.type === "runtime_unload") return runtimeMutate(action);
  const snap = await snapshot();
  if (action.type === "start") {
    // Already running or already starting: nothing to do.
    if (startPending || snap.ok) return answer(snap);
    if (snap.server !== "stopped") return refusal("start_unavailable");
    startFailed = false;
    startPending = invoke("ensure_ollama_running_unattended")
      .then(() => { startFailed = false; }, () => { startFailed = true; })
      .finally(() => {
        startPending = null;
        void useOllamaActivityStore.getState().fetchModels();
      });
    return answer(snap);
  }
  if (!snap.ok) return refusal("ollama_not_running");
  const row = snap.rows.find((r) => r.name === action.model) ?? snap.rows.find((r) => isListedModel(r.name, action.model));
  if (!row) return refusal("model_not_installed");
  if (row.remote === true) return refusal("model_not_local");
  const activity = useOllamaActivityStore.getState();
  if (action.type === "load") {
    // The load's own progress events (keyed by the listed name, which `row.name`
    // is) can beat this answer: a model Ollama refuses at once fails in
    // milliseconds. Marking after one has landed would overwrite its "error",
    // or re-add a "loading" its "success" already cleared — and nothing would
    // ever clear that one. So watch the entry while the command runs.
    let heard = false;
    const stopWatching = useOllamaActivityStore.subscribe((state, prev) => {
      if (state.loads[row.name] !== prev.loads[row.name]) heard = true;
    });
    let listed: string;
    try {
      listed = await invoke<string>("load_installed_ollama_model", { model: row.name });
    } catch (error) {
      return refusal(codeOf(error));
    } finally {
      stopWatching();
    }
    // A resident model is only re-pinned, which ends in milliseconds — marking
    // it could land after its own "success" and stick. A real load shows its
    // own events within moments; this covers the gap until the first one.
    if (!row.running && !heard) activity.markLoad(typeof listed === "string" && listed ? listed : row.name, "loading");
    return answer();
  }
  // A load in flight is not cut short — unless the model is already resident,
  // where a "loading" entry is a re-pin or stale. An idle model has nothing to
  // unload.
  if (!row.running) {
    return loadStateOf(row.name, activity.loads) === "loading" ? refusal("model_loading") : answer();
  }
  try {
    await invoke("stop_ollama_model", { model: row.name });
  } catch (error) {
    return refusal(error === "not_running" ? "ollama_not_running" : "unreachable");
  }
  void activity.fetchModels();
  return answer();
}

/** Forget a pending Start between tests. */
export function __resetMobileLocalModelsForTests(): void {
  startPending = null;
  startFailed = false;
  runtimeLoads.clear();
}
